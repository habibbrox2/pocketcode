import { afterEach, describe, expect, it, vi } from "vitest";
import { assertFetchableUrl, executeWebTool } from "@/lib/web-tools";

afterEach(() => {
  vi.unstubAllGlobals();
});

function html(body: string, status = 200) {
  return new Response(body, { status, headers: { "content-type": "text/html" } });
}

const htmlResults = `
<div class="result results_links results_links_deep web-result">
  <a rel="nofollow" class="result__a" href="https://example.com/one">First &amp; Result</a>
  <a class="result__snippet">Snippet for one &lt;here&gt;</a>
</div>
<div class="result results_links results_links_deep web-result">
  <a rel="nofollow" class="result__a" href="//duckduckgo.com/l/?uddg=https%3A%2F%2Fexample.org%2Ftwo&amp;rut=abc">Second</a>
  <a class="result__snippet">Snippet two</a>
</div>`;

const liteResults = `
<a rel="nofollow" href="https://example.net/lite" class='result-link'>Lite Result</a>
<td class='result-snippet'>Lite snippet</td>`;

describe("assertFetchableUrl", () => {
  it("accepts public HTTP(S) URLs", () => {
    expect(assertFetchableUrl("https://example.com/docs?a=1").toString()).toBe("https://example.com/docs?a=1");
  });

  it.each([
    "http://localhost:3000/api",
    "http://127.0.0.1/",
    "http://169.254.169.254/latest/meta-data/",
    "http://10.0.0.5/",
    "http://192.168.1.1/",
    "http://[::1]/",
    "http://metadata/",
    "http://intranet.corp/",
    "file:///etc/passwd",
    "https://user:pass@example.com/",
  ])("rejects %s", (value) => {
    expect(() => assertFetchableUrl(value)).toThrow();
  });
});

describe("web_search", () => {
  it("parses DuckDuckGo html results and unwraps redirect links", async () => {
    const fetchMock = vi.fn().mockResolvedValue(html(htmlResults));
    vi.stubGlobal("fetch", fetchMock);

    const output = await executeWebTool("web_search", { query: "pocket harness" });

    expect(output).toContain("DuckDuckGo results for pocket harness");
    expect(output).toContain("1. First & Result");
    expect(output).toContain("https://example.com/one");
    expect(output).toContain("Snippet for one <here>");
    expect(output).toContain("https://example.org/two");
    const requested = String((fetchMock.mock.calls[0][0] as URL).toString());
    expect(requested).toContain("q=pocket+harness");
  });

  it("falls back to the lite endpoint when the html endpoint is rate limited", async () => {
    const fetchMock = vi.fn(async (input: unknown) => {
      const url = String(input);
      return url.includes("html.duckduckgo.com") ? html("", 429) : html(liteResults);
    });
    vi.stubGlobal("fetch", fetchMock);

    const output = await executeWebTool("web_search", { query: "fallback" });

    expect(output).toContain("lite.duckduckgo.com");
    expect(output).toContain("Lite Result");
    expect(output).toContain("https://example.net/lite");
    // The rate-limited html endpoint is retried once before the fallback runs.
    expect(fetchMock).toHaveBeenCalledTimes(3);
  });

  it("reports a clear, actionable error when every endpoint is blocked", async () => {
    const fetchMock = vi.fn().mockResolvedValue(html("blocked", 403));
    vi.stubGlobal("fetch", fetchMock);

    await expect(executeWebTool("web_search", { query: "blocked" })).rejects.toThrow(/rate limiting the server/i);
  });

  it("requires a query", async () => {
    await expect(executeWebTool("web_search", { query: "  " })).rejects.toThrow(/non-empty query/i);
  });
});

describe("web_fetch", () => {
  it("follows public redirects and strips markup", async () => {
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(new Response(null, { status: 302, headers: { location: "https://example.com/final" } }))
      .mockResolvedValueOnce(html("<html><body><p>Hello</p><script>bad()</script></body></html>"));
    vi.stubGlobal("fetch", fetchMock);

    const output = await executeWebTool("web_fetch", { url: "https://example.com/start" });

    expect(output).toContain("URL: https://example.com/final");
    expect(output).toContain("Hello");
    expect(output).not.toContain("bad()");
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("refuses a redirect into a private network", async () => {
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(new Response(null, { status: 302, headers: { location: "http://169.254.169.254/latest" } }));
    vi.stubGlobal("fetch", fetchMock);

    await expect(executeWebTool("web_fetch", { url: "https://example.com/start" })).rejects.toThrow(/Private, loopback/i);
  });

  it("explains authentication and blocking failures", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response("nope", { status: 401 })));

    await expect(executeWebTool("web_fetch", { url: "https://example.com/private" })).rejects.toThrow(/may require authentication/i);
  });

  it("rejects a missing url argument", async () => {
    await expect(executeWebTool("web_fetch", {})).rejects.toThrow(/requires a URL/i);
  });
});
