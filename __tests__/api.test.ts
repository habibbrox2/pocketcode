import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { NextRequest } from "next/server";

const dbMocks = vi.hoisted(() => ({ execute: vi.fn() }));

vi.mock("@/db", () => ({ db: { execute: dbMocks.execute } }));

import { GET as healthGET } from "@/app/api/health/route";
import {
  DELETE as notFoundDELETE,
  GET as notFoundGET,
  HEAD as notFoundHEAD,
  OPTIONS as notFoundOPTIONS,
  PATCH as notFoundPATCH,
  POST as notFoundPOST,
  PUT as notFoundPUT,
} from "@/app/api/[...notfound]/route";

function fakeRequest(headers: Record<string, string> = {}): NextRequest {
  return { headers: new Headers(headers) } as unknown as NextRequest;
}

beforeEach(() => {
  dbMocks.execute.mockReset();
});

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("unknown API routes", () => {
  const handlers = [
    ["GET", notFoundGET],
    ["POST", notFoundPOST],
    ["PUT", notFoundPUT],
    ["PATCH", notFoundPATCH],
    ["DELETE", notFoundDELETE],
    ["OPTIONS", notFoundOPTIONS],
    ["HEAD", notFoundHEAD],
  ] as const;

  it.each(handlers)("%s returns a JSON 404, never the app HTML shell", async (_method, handler) => {
    const response = await handler();
    expect(response.status).toBe(404);
    await expect(response.json()).resolves.toEqual({ error: "API route not found." });
  });
});

describe("GET /api/health", () => {
  it("reports ok when the database answers", async () => {
    vi.stubEnv("API_AUTH_TOKEN", "");
    dbMocks.execute.mockResolvedValue([{ "?column?": 1 }]);

    const response = await healthGET(fakeRequest());
    expect(response.status).toBe(200);
    const body = await response.json();
    expect(body.ok).toBe(true);
    expect(body.authRequired).toBe(false);
    expect(body.authenticated).toBe(true);
  });

  it("reports auth state without leaking token material", async () => {
    vi.stubEnv("API_AUTH_TOKEN", "top-secret-token");
    dbMocks.execute.mockResolvedValue([{ "?column?": 1 }]);

    const unauthenticated = await (await healthGET(fakeRequest())).json();
    expect(unauthenticated.authRequired).toBe(true);
    expect(unauthenticated.authenticated).toBe(false);

    const authenticated = await (await healthGET(fakeRequest({ authorization: "Bearer top-secret-token" }))).json();
    expect(authenticated.authenticated).toBe(true);

    const serialized = JSON.stringify([unauthenticated, authenticated]);
    expect(serialized).not.toContain("top-secret-token");
  });

  it("returns 500 {ok:false} when the database is unreachable", async () => {
    vi.stubEnv("API_AUTH_TOKEN", "");
    dbMocks.execute.mockRejectedValue(new Error("connect ECONNREFUSED"));

    const response = await healthGET(fakeRequest());
    expect(response.status).toBe(500);
    const body = await response.json();
    expect(body.ok).toBe(false);
  });
});
