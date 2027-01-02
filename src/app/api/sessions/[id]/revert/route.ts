import { NextRequest, NextResponse } from "next/server";
import { and, eq, gte, inArray } from "drizzle-orm";
import { db } from "@/db";
import { messages, runs, sessions, toolActions } from "@/db/schema";
import { apiError, HttpError, readJsonBody, requiredString } from "@/lib/http";
import { getBootstrap } from "@/lib/workspace";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
type Context = { params: Promise<{ id: string }> };

/**
 * POST /api/sessions/[id]/revert { messageId }
 * Rewinds the conversation: deletes the target message and everything
 * after it (plus their runs/tool actions), so the user can retry from
 * that point with a fresh prompt. Rejected while a run is in progress.
 */
export async function POST(request: NextRequest, context: Context) {
  try {
    const { id: sessionId } = await context.params;
    const body = (await readJsonBody(request, 64000)) as { messageId?: string };
    const messageId = requiredString(body.messageId, "Message ID", 80);
    const [session] = await db.select().from(sessions).where(eq(sessions.id, sessionId)).limit(1);
    if (!session) throw new HttpError("Session not found.", 404);
    if (session.status === "running") throw new HttpError("Stop the current run before reverting messages.", 409);
    const [target] = await db
      .select()
      .from(messages)
      .where(and(eq(messages.id, messageId), eq(messages.sessionId, sessionId)))
      .limit(1);
    if (!target) throw new HttpError("Message not found.", 404);
    const doomed = await db
      .select({ id: messages.id, runId: messages.runId })
      .from(messages)
      .where(and(eq(messages.sessionId, sessionId), gte(messages.sequence, target.sequence)));
    const doomedIds = doomed.map((row) => row.id);
    const runIds = Array.from(new Set(doomed.map((row) => row.runId).filter((runId): runId is string => Boolean(runId))));
    if (doomedIds.length) {
      await db.delete(toolActions).where(inArray(toolActions.messageId, doomedIds));
      await db.delete(messages).where(inArray(messages.id, doomedIds));
    }
    if (runIds.length) {
      await db.delete(toolActions).where(inArray(toolActions.runId, runIds));
      await db.delete(runs).where(inArray(runs.id, runIds));
    }
    await db.update(sessions).set({ status: "idle", updatedAt: new Date() }).where(eq(sessions.id, sessionId));
    return NextResponse.json({ ok: true, workspace: await getBootstrap(sessionId) });
  } catch (error) {
    return apiError(error);
  }
}
