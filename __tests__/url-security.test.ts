import { afterEach, describe, expect, it, vi } from "vitest";
import {
  assertFetchableUrl,
  assertOutboundUrl,
  fetchOutbound,
  fetchOutboundDetailed,
  isPrivateOrLocalHost,
  privateOutboundAllowed,
} from "@/lib/url-security";

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

describe("isPrivateOrLocalHost", () => {
  it.each([
    "127.0.0.1",
    "10.0.0.5",
    "172.16.0.1",
    "172.31.255.255",
    "192.168.1.1",
    "169.254.169.254",
    "100.64.0.1",
    "100.127.0.1",
    "0.0.0.0",
    "224.0.0.1",
    "::1",
    "::",
    "fe80::1",
    "fd00::1",
    "::ffff:127.0.0.1",
    "localhost",
    "api.localhost",
    "printer.local",
    "db.internal",
    "host.lan",
    "metadata", // single-label: only resolvable via local search domains
    "",
  ])("blocks %s", (host) => {
    expect(isPrivateOrLocalHost(host)).toBe(true);
  });

  it.each([
    "api.example.com",
    "api.openai.com",
    "8.8.8.8",
    "172.15.0.1", // just outside 172.16/12
    "172.32.0.1",
    "100.63.0.1", // just outside CGNAT 100.64/10
    "100.128.0.1",
    "2606:4700:4700::1111",
  ])("allows public host %s", (host) => {
    expect(isPrivateOrLocalHost(host)).toBe(false);
  });
});

describe("assertOutboundUrl", () => {
  it("accepts credential-free public HTTPS URLs", () => {
    const url = assertOutboundUrl("https://api.example.com/v1/chat");
    expect(url.hostname).toBe("api.example.com");
  });

  it.each([
    ["http://127.0.0.1:11434/v1", /private/],
    ["http://169.254.169.254/latest/meta-data", /private/],
    ["ftp://example.com/file", /HTTP or HTTPS/],
    ["file:///etc/passwd", /HTTP or HTTPS/],
    ["https://user:pass@example.com/", /embedded credentials/],
    ["not a url", /absolute HTTP or HTTPS/],
  ])("rejects %s", (value, pattern) => {
    expect(() => assertOutboundUrl(value)).toThrow(pattern as RegExp);
  });

  it("honors allowPrivate for self-hosted endpoints but never credentials", () => {
    expect(assertOutboundUrl("http://127.0.0.1:11434/v1", { allowPrivate: true }).hostname).toBe("127.0.0.1");
    expect(() => assertOutboundUrl("https://root:pw@127.0.0.1/", { allowPrivate: true })).toThrow(/credentials/);
    expect(() => assertOutboundUrl("file:///etc/passwd", { allowPrivate: true })).toThrow(/HTTPS/);
  });

  it("can forbid query strings and fragments (provider base URLs)", () => {
    expect(() => assertOutboundUrl("https://api.example.com/v1?key=1", { allowQuery: false })).toThrow(/query/);
    expect(() => assertOutboundUrl("https://api.example.com/v1#frag", { allowHash: false })).toThrow(/fragment/);
  });

  it("assertFetchableUrl always uses the strict public policy", () => {
    expect(() => assertFetchableUrl("http://192.168.0.9/admin")).toThrow(/private/);
    expect(assertFetchableUrl("https://example.com/page").hostname).toBe("example.com");
  });
});

describe("privateOutboundAllowed", () => {
  it("defaults to false for every kind", () => {
    vi.stubEnv("ALLOW_PRIVATE_PROVIDER_URLS", "");
    vi.stubEnv("ALLOW_PRIVATE_CONNECTOR_URLS", "");
    vi.stubEnv("ALLOW_PRIVATE_OUTBOUND_URLS", "");
    expect(privateOutboundAllowed("provider")).toBe(false);
    expect(privateOutboundAllowed("connector")).toBe(false);
    expect(privateOutboundAllowed("generic")).toBe(false);
  });

  it("respects per-kind flags and the global override", () => {
    vi.stubEnv("ALLOW_PRIVATE_PROVIDER_URLS", "1");
    expect(privateOutboundAllowed("provider")).toBe(true);
    expect(privateOutboundAllowed("connector")).toBe(false);

    vi.stubEnv("ALLOW_PRIVATE_OUTBOUND_URLS", "1");
    expect(privateOutboundAllowed("generic")).toBe(true);
    expect(privateOutboundAllowed("connector")).toBe(true);
  });
});

describe("fetchOutbound redirects", () => {
  const ok = (body = "hello") => new Response(body, { status: 200 });

  it("follows a public redirect and reports the final URL", async () => {
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(new Response(null, { status: 302, headers: { location: "https://example.com/final" } }))
      .mockResolvedValueOnce(ok());
    vi.stubGlobal("fetch", fetchMock);

    const { response, finalUrl } = await fetchOutboundDetailed("https://example.com/start");
    expect(response.ok).toBe(true);
    expect(finalUrl).toBe("https://example.com/final");
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("refuses a redirect into a private network", async () => {
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(new Response(null, { status: 302, headers: { location: "http://169.254.169.254/latest" } }));
    vi.stubGlobal("fetch", fetchMock);

    await expect(fetchOutbound("https://example.com/start")).rejects.toThrow(/169\.254|private/);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("strips credential headers on cross-origin redirects only", async () => {
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(new Response(null, { status: 302, headers: { location: "https://other.example.net/next" } }))
      .mockResolvedValueOnce(ok());
    vi.stubGlobal("fetch", fetchMock);

    await fetchOutbound("https://example.com/start", {
      headers: { authorization: "Bearer secret", "x-api-key": "k", "x-keep": "1" },
    });
    const secondHeaders = new Headers(fetchMock.mock.calls[1][1].headers as HeadersInit);
    expect(secondHeaders.get("authorization")).toBeNull();
    expect(secondHeaders.get("x-api-key")).toBeNull();
    expect(secondHeaders.get("x-keep")).toBe("1");
  });

  it("enforces the redirect limit", async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      new Response(null, { status: 302, headers: { location: "https://example.com/loop" } }),
    );
    vi.stubGlobal("fetch", fetchMock);

    await expect(fetchOutbound("https://example.com/loop", {}, { maxRedirects: 2 })).rejects.toThrow(/Too many redirects/);
    expect(fetchMock).toHaveBeenCalledTimes(3);
  });
});
