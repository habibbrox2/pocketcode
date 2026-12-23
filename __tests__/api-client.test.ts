import { afterEach, describe, expect, it, vi } from "vitest";
import {
  apiFetch,
  apiUrl,
  getApiBase,
  normalizeApiBase,
  parseApiResponse,
  readJsonBody,
  setApiBase,
  testServerConnection,
} from "@/lib/api-client";

afterEach(() => {
  setApiBase("");
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  vi.resetModules();
});

describe("normalizeApiBase", () => {
  it("normalizes a full URL and drops trailing slashes and paths", () => {
    expect(normalizeApiBase("  https://pocket.example.com/workspace/  ")).toBe("https://pocket.example.com");
  });

  it("adds https when the scheme is omitted", () => {
    expect(normalizeApiBase("pocket.example.com")).toBe("https://pocket.example.com");
  });

  it("returns an empty string for blank input", () => {
    expect(normalizeApiBase("   ")).toBe("");
  });

  it("rejects non-http schemes", () => {
    expect(() => normalizeApiBase("ftp://pocket.example.com")).toThrow(/HTTP or HTTPS/i);
  });

  it("accepts the workspace page path as a convenience", () => {
    expect(normalizeApiBase("https://pocket.example.com/workspace")).toBe("https://pocket.example.com");
  });

  it("rejects other URL paths instead of silently discarding them", () => {
    expect(() => normalizeApiBase("https://pocket.example.com/backend")).toThrow(/server origin/i);
  });

  it("ignores a malformed build-time URL instead of crashing the client bundle", async () => {
    vi.resetModules();
    vi.stubEnv("NEXT_PUBLIC_API_BASE_URL", "https://");
    const client = await import("@/lib/api-client");
    expect(client.getApiBase()).toBe("");
  });
});

describe("apiUrl", () => {
  it("prefixes relative API paths with the configured server", () => {
    setApiBase("https://pocket.example.com/");
    expect(apiUrl("/api/bootstrap?sessionId=1")).toBe("https://pocket.example.com/api/bootstrap?sessionId=1");
  });

  it("keeps relative API paths same-origin when no server is configured", () => {
    setApiBase("");
    expect(apiUrl("/api/bootstrap")).toBe("/api/bootstrap");
  });

  it("routes apiFetch through the configured server", async () => {
    setApiBase("https://pocket.example.com");
    const fetchMock = vi.fn(async () => Response.json({ ok: true }));
    vi.stubGlobal("fetch", fetchMock);
    await apiFetch("/api/bootstrap");
    expect(fetchMock).toHaveBeenCalledWith("https://pocket.example.com/api/bootstrap", undefined);
  });

  it("exposes the active base URL", () => {
    setApiBase("https://pocket.example.com/workspace");
    expect(getApiBase()).toBe("https://pocket.example.com");
  });
});

describe("readJsonBody", () => {
  it("explains HTML responses instead of exposing a JSON parse error", async () => {
    const response = new Response("<!DOCTYPE html><html><body>404</body></html>", { status: 404 });
    await expect(readJsonBody(response)).rejects.toThrow(/HTML page instead of JSON/i);
  });
});

describe("parseApiResponse", () => {
  it("returns parsed JSON for successful responses", async () => {
    const response = Response.json({ ok: true });
    await expect(parseApiResponse<{ ok: boolean }>(response)).resolves.toEqual({ ok: true });
  });

  it("throws the server error message for failed responses", async () => {
    const response = Response.json({ error: "Database unavailable" }, { status: 500 });
    await expect(parseApiResponse(response)).rejects.toThrow("Database unavailable");
  });
});

describe("testServerConnection", () => {
  it("accepts a healthy Pocket Code server", async () => {
    const fetchMock = vi.fn(async () => Response.json({ ok: true }));
    vi.stubGlobal("fetch", fetchMock);

    await expect(testServerConnection("pocket.example.com/workspace")).resolves.toBe("https://pocket.example.com");
    expect(fetchMock).toHaveBeenCalledWith("https://pocket.example.com/api/health", expect.objectContaining({ cache: "no-store" }));
  });

  it("rejects an HTML response from a static host", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response("<!DOCTYPE html>", { status: 200 })));
    await expect(testServerConnection("https://static.example.com")).rejects.toThrow(/HTML page instead of JSON/i);
  });

  it("rejects a server whose database health check fails", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => Response.json({ ok: false }, { status: 500 })));
    await expect(testServerConnection("https://pocket.example.com")).rejects.toThrow(/health check failed/i);
  });
});
