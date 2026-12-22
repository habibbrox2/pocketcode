import { NextResponse } from "next/server";
import { ne, sql } from "drizzle-orm";
import { db } from "@/db";
import { sessions } from "@/db/schema";
import { createSession } from "@/lib/agent";
import { apiError } from "@/lib/http";
import { getBootstrap } from "@/lib/workspace";

export const dynamic = "force-dynamic";

export async function DELETE() {
  try {
    const [active] = await db.select({ count: sql<number>`count(*)` }).from(sessions).where(ne(sessions.status, "idle"));
    if (Number(active?.count ?? 0) > 0) throw new Error("Resolve active runs before deleting all sessions.");
    const existing = await db.select().from(sessions).limit(1);
    await db.delete(sessions);
    if (existing[0]) await createSession(existing[0].projectId, existing[0].providerId ?? undefined);
    return NextResponse.json({ ok: true, workspace: await getBootstrap() });
  } catch (error) { return apiError(error); }
}
