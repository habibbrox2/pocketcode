import { NextRequest, NextResponse } from "next/server";
import { eq } from "drizzle-orm";
import { db } from "@/db";
import { providers, sessions } from "@/db/schema";
import { apiError, requiredString, readJsonBody } from "@/lib/http";
import { getBootstrap } from "@/lib/workspace";

export const dynamic = "force-dynamic";
type Context = { params: Promise<{ id: string }> };

export async function PATCH(request: NextRequest, context: Context) {
  try {
    const { id } = await context.params;
    const [session] = await db.select().from(sessions).where(eq(sessions.id, id)).limit(1);
    if (!session) throw new Error("Session not found.");
    if (session.status !== "idle") throw new Error("Finish or resolve the active run before changing session settings.");
    const body = (await readJsonBody(request, 256000)) as Record<string, unknown>;
    const values: Partial<typeof sessions.$inferInsert> = { updatedAt: new Date() };
    if (typeof body.title === "string") values.title = requiredString(body.title, "Title", 100);
    if (typeof body.systemPrompt === "string") {
      if (body.systemPrompt.length > 20_000) throw new Error("System prompt is too long.");
      values.systemPrompt = body.systemPrompt;
    }
    if (typeof body.maxSteps === "number") values.maxSteps = Math.min(30, Math.max(1, Math.round(body.maxSteps)));
    if (typeof body.providerId === "string") {
      const [provider] = await db.select().from(providers).where(eq(providers.id, body.providerId)).limit(1);
      if (!provider) throw new Error("Provider not found.");
      values.providerId = provider.id;
      values.model = provider.model;
    }
    await db.update(sessions).set(values).where(eq(sessions.id, id));
    return NextResponse.json({ ok: true, workspace: await getBootstrap(id) });
  } catch (error) {
    return apiError(error);
  }
}

export async function DELETE(_request: NextRequest, context: Context) {
  try {
    const { id } = await context.params;
    const [session] = await db.select().from(sessions).where(eq(sessions.id, id)).limit(1);
    if (!session) throw new Error("Session not found.");
    if (session.status !== "idle") throw new Error("Resolve the active run before deleting this session.");
    await db.delete(sessions).where(eq(sessions.id, id));
    return NextResponse.json({ ok: true, workspace: await getBootstrap() });
  } catch (error) {
    return apiError(error);
  }
}
