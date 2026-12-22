import { NextRequest, NextResponse } from "next/server";
import { getBootstrap } from "@/lib/workspace";
import { apiError } from "@/lib/http";

export const dynamic = "force-dynamic";

export async function GET(request: NextRequest) {
  try {
    const data = await getBootstrap(request.nextUrl.searchParams.get("sessionId"));
    return NextResponse.json(data, { headers: { "cache-control": "no-store" } });
  } catch (error) {
    return apiError(error, 500);
  }
}
