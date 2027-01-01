import { describe, expect, it } from "vitest";
import type { NextRequest } from "next/server";
import { apiError, HttpError, readJsonBody, requiredString } from "@/lib/http";

function fakeRequest(body: string, headers: Record<string, string> = {}): NextRequest {
  return {
    headers: new Headers(headers),
    text: async () => body,
  } as unknown as NextRequest;
}

describe("readJsonBody", () => {
  it("parses a valid JSON body", async () => {
    await expect(readJsonBody(fakeRequest('{"a":1}'))).resolves.toEqual({ a: 1 });
  });

  it("rejects an empty body with 400", async () => {
    await expect(readJsonBody(fakeRequest("   "))).rejects.toMatchObject({
      name: "HttpError",
      status: 400,
      message: expect.stringMatching(/required/),
    });
  });

  it("rejects malformed JSON with 400", async () => {
    await expect(readJsonBody(fakeRequest("{oops"))).rejects.toMatchObject({
      status: 400,
      message: expect.stringMatching(/valid JSON/),
    });
  });

  it("rejects an oversized declared Content-Length with 413 before reading", async () => {
    const request = fakeRequest("{}", { "content-length": "2000000" });
    await expect(readJsonBody(request, 1_000_000)).rejects.toMatchObject({
      status: 413,
      message: expect.stringMatching(/byte limit/),
    });
  });

  it("rejects an oversized actual body even when Content-Length lies", async () => {
    const big = JSON.stringify({ data: "x".repeat(5000) });
    await expect(readJsonBody(fakeRequest(big), 1024)).rejects.toMatchObject({ status: 413 });
  });

  it("measures UTF-8 bytes, not characters", async () => {
    const body = JSON.stringify({ emoji: "🔥".repeat(300) }); // ~1200 bytes, ~312 chars
    await expect(readJsonBody(fakeRequest(body), 1024)).rejects.toMatchObject({ status: 413 });
  });

  it("allows bodies up to the configured ceiling (agent attachments)", async () => {
    const body = JSON.stringify({ data: "x".repeat(100_000) });
    await expect(readJsonBody(fakeRequest(body), 16_000_000)).resolves.toMatchObject({
      data: expect.stringContaining("xxxx"),
    });
  });
});

describe("apiError / HttpError", () => {
  it("maps HttpError status onto the response", async () => {
    const response = apiError(new HttpError("too big", 413));
    expect(response.status).toBe(413);
    await expect(response.json()).resolves.toEqual({ error: "too big" });
  });

  it("defaults plain errors to 400 and hides non-Error detail", async () => {
    const response = apiError(new Error("bad input"));
    expect(response.status).toBe(400);
    await expect(response.json()).resolves.toEqual({ error: "bad input" });
    const fallback = apiError("nope");
    await expect(fallback.json()).resolves.toEqual({ error: "Unexpected server error" });
  });
});

describe("requiredString", () => {
  it("trims and bounds string fields", () => {
    expect(requiredString("  value  ", "Name")).toBe("value");
    expect(() => requiredString("", "Name")).toThrow(/required/);
    expect(() => requiredString(42, "Name")).toThrow(/required/);
    expect(() => requiredString("x".repeat(11), "Name", 10)).toThrow(/under 10 characters/);
  });
});
