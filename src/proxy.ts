import { NextResponse, type NextRequest } from "next/server";
import {
  apiAuthMisconfigured,
  apiAuthRequired,
  configuredApiToken,
  hasValidApiToken,
} from "@/lib/api-auth";

const defaultAllowedOrigins = new Set(["https://localhost", "http://localhost", "capacitor://localhost"]);
const corsMethods = "GET, POST, PUT, PATCH, DELETE, OPTIONS";
const corsHeaders = "Content-Type, Authorization, X-API-Key, Accept";

export function isAllowedOrigin(origin: string): boolean {
  if (defaultAllowedOrigins.has(origin)) return true;
  const extraOrigins = (process.env.API_CORS_ORIGINS ?? "")
    .split(",")
    .map((item) => item.trim())
    .filter(Boolean);
  return extraOrigins.includes(origin);
}

function applyApiHeaders(response: NextResponse, origin: string, allowed: boolean) {
  response.headers.set("Vary", "Origin");
  response.headers.set("Cache-Control", "no-store");
  response.headers.set("X-Content-Type-Options", "nosniff");
  response.headers.set("Referrer-Policy", "no-referrer");
  if (allowed) {
    response.headers.set("Access-Control-Allow-Origin", origin);
    response.headers.set("Access-Control-Allow-Methods", corsMethods);
    response.headers.set("Access-Control-Allow-Headers", corsHeaders);
  }
  return response;
}

function jsonError(origin: string, allowed: boolean, status: number, message: string, extraHeaders: Record<string, string> = {}) {
  const response = NextResponse.json({ error: message }, { status });
  for (const [key, value] of Object.entries(extraHeaders)) response.headers.set(key, value);
  return applyApiHeaders(response, origin, allowed);
}

// Best-effort single-instance throttle for the expensive endpoints. Real
// deployments should also enforce limits at the reverse proxy / platform.
const EXPENSIVE_PATH = /\/api\/(agent(?:\/(?:continue|retry))?|providers\/(?:test|models)|connectors\/test|memories\/generate)$/;
const RATE_LIMIT = 20;
const RATE_WINDOW_MS = 60_000;
const rateBuckets = new Map<string, number[]>();

export function checkRateLimit(key: string, now = Date.now()): boolean {
  const cutoff = now - RATE_WINDOW_MS;
  const recent = (rateBuckets.get(key) ?? []).filter((timestamp) => timestamp > cutoff);
  if (recent.length >= RATE_LIMIT) {
    rateBuckets.set(key, recent);
    return false;
  }
  recent.push(now);
  rateBuckets.set(key, recent);
  return true;
}

function rateLimitKey(request: NextRequest): string {
  const forwarded = request.headers.get("x-forwarded-for") ?? "";
  const ip = forwarded.split(",")[0]?.trim() || request.headers.get("x-real-ip") || "unknown";
  return `${ip}:${request.nextUrl.pathname}`;
}

export { apiAuthMisconfigured, apiAuthRequired, configuredApiToken, hasValidApiToken };

export function proxy(request: NextRequest) {
  const origin = request.headers.get("origin") ?? "";
  const allowed = origin !== "" && isAllowedOrigin(origin);
  const isPreflight = request.method === "OPTIONS";
  const pathname = request.nextUrl.pathname;

  if (isPreflight) {
    const response = new NextResponse(null, { status: 204 });
    applyApiHeaders(response, origin, allowed);
    if (allowed) {
      response.headers.set("Access-Control-Max-Age", "86400");
    }
    return response;
  }

  if (apiAuthRequired(pathname)) {
    if (apiAuthMisconfigured()) {
      return jsonError(
        origin,
        allowed,
        503,
        "API authentication is not configured. Set API_AUTH_TOKEN on the server, or set ALLOW_UNAUTHENTICATED_API=1 only behind a trusted private proxy.",
      );
    }
    if (!hasValidApiToken(request.headers)) {
      return jsonError(origin, allowed, 401, "Unauthorized. Send the PocketCode API token as a Bearer token.", {
        "WWW-Authenticate": "Bearer",
      });
    }
  }

  if (request.method === "POST" && EXPENSIVE_PATH.test(pathname) && !checkRateLimit(rateLimitKey(request))) {
    return jsonError(origin, allowed, 429, "Too many requests. Wait a minute and try again.", {
      "Retry-After": "60",
    });
  }

  const response = NextResponse.next();
  return applyApiHeaders(response, origin, allowed);
}

export const config = {
  matcher: "/api/:path*",
};
