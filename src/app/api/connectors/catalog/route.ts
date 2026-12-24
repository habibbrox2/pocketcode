import { NextRequest, NextResponse } from "next/server";
import { getConnectorDirectory } from "@/lib/connector-remote";
import { apiError } from "@/lib/http";

export const dynamic = "force-dynamic";
export const maxDuration = 30;

export async function GET(request: NextRequest) {
  try {
    const refresh = request.nextUrl.searchParams.get("refresh") === "1";
    const directory = await getConnectorDirectory(refresh);
    return NextResponse.json(directory);
  } catch (error) {
    return apiError(error);
  }
}
