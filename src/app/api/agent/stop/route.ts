import { NextRequest, NextResponse } from "next/server";
import { db } from "@/db";
import { runs, sessions } from "@/db/schema";
import { and, eq, sql } from "drizzle-orm";
import { apiError, requiredString, readJsonBody } from "@/lib/http";
import { requestRunCancellation } from "@/lib/run-cancellation";
import { getBootstrap } from "@/lib/workspace";

export const dynamic = "force-dynamic";

export async function POST(request: NextRequest) {
  try {
    const body = (await readJsonBody(request, 64000)) as { sessionId?: string };
    const sessionId = requiredString(body.sessionId, "Session ID", 80);
    const activeRuns = await db
      .select({ id: runs.id })
      .from(runs)
      .where(and(eq(runs.sessionId, sessionId), sql`${runs.status} in ('running', 'awaiting_approval')`));
    for (const active of activeRuns) requestRunCancellation(active.id);
    await db
      .update(runs)
      .set({ status: "cancelled", completedAt: new Date(), error: "Stopped by user." })
      .where(and(eq(runs.sessionId, sessionId), sql`${runs.status} in ('running', 'awaiting_approval')`));
    await db.update(sessions).set({ status: "idle", updatedAt: new Date() }).where(eq(sessions.id, sessionId));
    const workspace = await getBootstrap(sessionId);
    return NextResponse.json({ ok: true, workspace });
  } catch (error) {
    return apiError(error);
  }
}
