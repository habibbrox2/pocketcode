import { NextRequest, NextResponse } from "next/server";
import { getAppPreferences, updateAppPreferences } from "@/lib/preferences-store";
import { apiError, readJsonBody } from "@/lib/http";

export const dynamic = "force-dynamic";

export async function GET() {
  try { return NextResponse.json({ preferences: await getAppPreferences() }); }
  catch (error) { return apiError(error, 500); }
}

export async function PATCH(request: NextRequest) {
  try {
    const body = await readJsonBody(request, 64000) as Record<string, unknown>;
    return NextResponse.json({ preferences: await updateAppPreferences(body) });
  } catch (error) { return apiError(error); }
}
