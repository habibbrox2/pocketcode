import { NextRequest, NextResponse } from "next/server";
import { asc, eq, ne } from "drizzle-orm";
import { db } from "@/db";
import { providers } from "@/db/schema";
import { apiError, requiredString, readJsonBody } from "@/lib/http";
import { validateBaseUrl } from "@/lib/provider";
import { providerDTO } from "@/lib/records";
import { encryptSecret, secretHint } from "@/lib/secrets";
import { getBootstrap } from "@/lib/workspace";

export const dynamic = "force-dynamic";

type Context = { params: Promise<{ id: string }> };

export async function PATCH(request: NextRequest, context: Context) {
  try {
    const { id } = await context.params;
    const [current] = await db.select().from(providers).where(eq(providers.id, id)).limit(1);
    if (!current) throw new Error("Provider not found.");
    const body = (await readJsonBody(request, 64000)) as Record<string, unknown>;
    const values: Partial<typeof providers.$inferInsert> = { updatedAt: new Date() };
    if (typeof body.name === "string") values.name = requiredString(body.name, "Provider name", 80);
    if (typeof body.baseUrl === "string") values.baseUrl = validateBaseUrl(requiredString(body.baseUrl, "Base URL", 500));
    if (typeof body.model === "string") values.model = requiredString(body.model, "Model", 160);
    if (body.protocol === "anthropic" || body.protocol === "openai") values.protocol = body.protocol;
    if (typeof body.apiKey === "string" && body.apiKey.trim()) {
      values.apiKeyEncrypted = encryptSecret(body.apiKey.trim());
      values.keyHint = secretHint(body.apiKey.trim());
      values.lastTestStatus = null;
      values.lastTestError = null;
    }
    if (typeof body.maxTokens === "number") values.maxTokens = Math.min(64_000, Math.max(128, Math.round(body.maxTokens)));
    if (typeof body.temperature === "number") values.temperature = Math.min(2, Math.max(0, body.temperature));
    if (body.isActive === true) {
      await db.update(providers).set({ isActive: false }).where(ne(providers.id, id));
      values.isActive = true;
    }
    const [provider] = await db.update(providers).set(values).where(eq(providers.id, id)).returning();
    return NextResponse.json({ provider: providerDTO(provider), workspace: await getBootstrap() });
  } catch (error) {
    return apiError(error);
  }
}

export async function DELETE(_request: NextRequest, context: Context) {
  try {
    const { id } = await context.params;
    const [removed] = await db.delete(providers).where(eq(providers.id, id)).returning();
    if (!removed) throw new Error("Provider not found.");
    if (removed.isActive) {
      const [next] = await db.select().from(providers).orderBy(asc(providers.createdAt)).limit(1);
      if (next) await db.update(providers).set({ isActive: true }).where(eq(providers.id, next.id));
    }
    return NextResponse.json({ ok: true, workspace: await getBootstrap() });
  } catch (error) {
    return apiError(error);
  }
}
