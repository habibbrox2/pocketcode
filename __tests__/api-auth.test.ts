import { afterEach, describe, expect, it, vi } from "vitest";
import {
  apiAuthMisconfigured,
  apiAuthRequired,
  bearerTokenFromHeaders,
  configuredApiToken,
  hasValidApiToken,
  tokensMatch,
} from "@/lib/api-auth";

function stubAuthEnv({ token = "", allowOpen = "", nodeEnv = "test" }: { token?: string; allowOpen?: string; nodeEnv?: string }) {
  vi.stubEnv("API_AUTH_TOKEN", token);
  vi.stubEnv("ALLOW_UNAUTHENTICATED_API", allowOpen);
  vi.stubEnv("NODE_ENV", nodeEnv);
}

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("apiAuthRequired", () => {
  it("never requires auth for /api/health", () => {
    stubAuthEnv({ token: "secret", nodeEnv: "production" });
    expect(apiAuthRequired("/api/health")).toBe(false);
  });

  it("requires auth everywhere when a token is configured", () => {
    stubAuthEnv({ token: "secret" });
    expect(apiAuthRequired("/api/bootstrap")).toBe(true);
    expect(apiAuthRequired("/api/providers")).toBe(true);
  });

  it("fails closed in production without a token or explicit opt-out", () => {
    stubAuthEnv({ nodeEnv: "production" });
    expect(apiAuthRequired("/api/bootstrap")).toBe(true);
    expect(apiAuthMisconfigured()).toBe(true);
  });

  it("ALLOW_UNAUTHENTICATED_API=1 opens production deliberately", () => {
    stubAuthEnv({ nodeEnv: "production", allowOpen: "1" });
    expect(apiAuthRequired("/api/bootstrap")).toBe(false);
    expect(apiAuthMisconfigured()).toBe(false);
  });

  it("stays open in local development without a token", () => {
    stubAuthEnv({});
    expect(apiAuthRequired("/api/bootstrap")).toBe(false);
    expect(apiAuthMisconfigured()).toBe(false);
  });
});

describe("token validation", () => {
  it("trims the configured token", () => {
    stubAuthEnv({ token: "  spaced-token  " });
    expect(configuredApiToken()).toBe("spaced-token");
  });

  it("accepts Bearer and x-api-key credentials", () => {
    stubAuthEnv({ token: "s3cr3t" });
    expect(hasValidApiToken(new Headers({ authorization: "Bearer s3cr3t" }))).toBe(true);
    expect(hasValidApiToken(new Headers({ authorization: "bearer s3cr3t" }))).toBe(true);
    expect(hasValidApiToken(new Headers({ "x-api-key": "s3cr3t" }))).toBe(true);
  });

  it("rejects missing, wrong, and near-miss tokens", () => {
    stubAuthEnv({ token: "s3cr3t" });
    expect(hasValidApiToken(new Headers())).toBe(false);
    expect(hasValidApiToken(new Headers({ authorization: "Bearer s3cr3X" }))).toBe(false);
    expect(hasValidApiToken(new Headers({ authorization: "Bearer s3cr3t-longer" }))).toBe(false);
    expect(hasValidApiToken(new Headers({ authorization: "s3cr3t" }))).toBe(false);
  });

  it("is never valid when no token is configured", () => {
    stubAuthEnv({});
    expect(hasValidApiToken(new Headers({ authorization: "Bearer anything" }))).toBe(false);
  });

  it("bearerTokenFromHeaders prefers Authorization and falls back to x-api-key", () => {
    expect(bearerTokenFromHeaders(new Headers({ authorization: "Bearer a", "x-api-key": "b" }))).toBe("a");
    expect(bearerTokenFromHeaders(new Headers({ "x-api-key": "b" }))).toBe("b");
    expect(bearerTokenFromHeaders(new Headers({ authorization: "Basic abc" }))).toBe("");
  });

  it("tokensMatch is exact-length and exact-content", () => {
    expect(tokensMatch("abc", "abc")).toBe(true);
    expect(tokensMatch("abc", "abd")).toBe(false);
    expect(tokensMatch("abc", "abcd")).toBe(false);
    expect(tokensMatch("", "abc")).toBe(false);
    expect(tokensMatch("abc", "")).toBe(false);
  });
});
