import { NextResponse, type NextRequest } from "next/server";

const defaultAllowedOrigins = new Set(["https://localhost", "http://localhost", "capacitor://localhost"]);
const corsMethods = "GET, POST, PUT, PATCH, DELETE, OPTIONS";
const corsHeaders = "Content-Type, Authorization, Accept";

export function isAllowedOrigin(origin: string): boolean {
  if (defaultAllowedOrigins.has(origin)) return true;
  const extraOrigins = (process.env.API_CORS_ORIGINS ?? "")
    .split(",")
    .map((item) => item.trim())
    .filter(Boolean);
  return extraOrigins.includes(origin);
}

export function proxy(request: NextRequest) {
  const origin = request.headers.get("origin") ?? "";
  const allowed = origin !== "" && isAllowedOrigin(origin);
  const isPreflight = request.method === "OPTIONS";

  if (isPreflight) {
    const response = new NextResponse(null, { status: 204 });
    response.headers.set("Vary", "Origin");
    if (allowed) {
      response.headers.set("Access-Control-Allow-Origin", origin);
      response.headers.set("Access-Control-Allow-Methods", corsMethods);
      response.headers.set("Access-Control-Allow-Headers", corsHeaders);
      response.headers.set("Access-Control-Max-Age", "86400");
    }
    return response;
  }

  const response = NextResponse.next();
  response.headers.set("Vary", "Origin");
  if (allowed) {
    response.headers.set("Access-Control-Allow-Origin", origin);
    response.headers.set("Access-Control-Allow-Methods", corsMethods);
    response.headers.set("Access-Control-Allow-Headers", corsHeaders);
  }
  return response;
}

export const config = {
  matcher: "/api/:path*",
};
