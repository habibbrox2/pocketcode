import { describe, expect, it } from "vitest";
import { NextRequest } from "next/server";
import { isAllowedOrigin, proxy } from "@/proxy";

describe("CORS proxy", () => {
  it("allows Capacitor local origins and rejects unrelated origins", () => {
    expect(isAllowedOrigin("https://localhost")).toBe(true);
    expect(isAllowedOrigin("capacitor://localhost")).toBe(true);
    expect(isAllowedOrigin("https://evil.example")).toBe(false);
  });

  it("answers allowed preflight requests with CORS headers", () => {
    const request = new NextRequest("https://pocket.example.com/api/bootstrap", {
      method: "OPTIONS",
      headers: { origin: "https://localhost" },
    });
    const response = proxy(request);
    expect(response.status).toBe(204);
    expect(response.headers.get("access-control-allow-origin")).toBe("https://localhost");
    expect(response.headers.get("access-control-allow-methods")).toContain("PATCH");
  });

  it("does not grant CORS to unrelated origins", () => {
    const request = new NextRequest("https://pocket.example.com/api/bootstrap", {
      method: "OPTIONS",
      headers: { origin: "https://evil.example" },
    });
    const response = proxy(request);
    expect(response.headers.get("access-control-allow-origin")).toBeNull();
    expect(response.headers.get("vary")).toBe("Origin");
  });

  it("adds CORS headers to allowed simple requests", () => {
    const request = new NextRequest("https://pocket.example.com/api/bootstrap", {
      method: "GET",
      headers: { origin: "https://localhost" },
    });
    const response = proxy(request);
    expect(response.headers.get("access-control-allow-origin")).toBe("https://localhost");
    expect(response.headers.get("vary")).toBe("Origin");
  });
});
