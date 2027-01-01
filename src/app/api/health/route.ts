import { NextResponse, type NextRequest } from "next/server";
import { db } from "@/db";
import { sql } from "drizzle-orm";
import {
  apiAuthMisconfigured,
  configuredApiToken,
  hasValidApiToken,
  unauthenticatedApiAllowed,
} from "@/lib/api-auth";

export const dynamic = "force-dynamic";

export async function GET(request: NextRequest) {
  const tokenConfigured = Boolean(configuredApiToken());
  const authRequired = tokenConfigured || apiAuthMisconfigured();
  const authenticated = !authRequired || hasValidApiToken(request.headers);
  try {
    await db.execute(sql`select 1`);
    return NextResponse.json({
      ok: true,
      authRequired,
      authenticated,
      authMisconfigured: apiAuthMisconfigured(),
      unauthenticatedAllowed: unauthenticatedApiAllowed(),
    });
  } catch {
    return NextResponse.json({ ok: false, authRequired, authenticated }, { status: 500 });
  }
}
