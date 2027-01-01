import { NextRequest, NextResponse } from "next/server";
import { eq } from "drizzle-orm";
import { db } from "@/db";
import { providers } from "@/db/schema";
import { apiError, readJsonBody } from "@/lib/http";
import { testProvider, validateBaseUrl, type ProviderConnection } from "@/lib/provider";
import { decryptSecret } from "@/lib/secrets";

export const dynamic = "force-dynamic";
export const maxDuration = 90;

export async function POST(request: NextRequest) {
  let providerId: string | undefined;
  let credential = "";
  try {
    const body = (await readJsonBody(request, 128000)) as Record<string, unknown>;
    providerId = typeof body.providerId === "string" ? body.providerId : undefined;
    const stored = providerId
      ? (await db.select().from(providers).where(eq(providers.id, providerId)).limit(1))[0]
      : undefined;
    if (providerId && !stored) throw new Error("Provider not found.");
    const apiKey = typeof body.apiKey === "string" && body.apiKey.trim()
      ? body.apiKey.trim()
      : decryptSecret(stored?.apiKeyEncrypted ?? null);
    credential = apiKey;
    const connection: ProviderConnection = {
      protocol: (body.protocol ?? stored?.protocol) === "anthropic" ? "anthropic" : "openai",
      baseUrl: validateBaseUrl(String(body.baseUrl ?? stored?.baseUrl ?? "")),
      model: String(body.model ?? stored?.model ?? "").trim(),
      apiKey,
      maxTokens: 32,
      temperature: 0,
    };
    if (!connection.model) throw new Error("Model is required.");
    const result = await testProvider(connection);
    if (providerId) {
      await db
        .update(providers)
        .set({
          lastTestStatus: "connected",
          lastTestError: null,
          lastTestedAt: new Date(),
          updatedAt: new Date(),
        })
        .where(eq(providers.id, providerId));
    }
    return NextResponse.json({ ok: true, ...result });
  } catch (error) {
    const rawMessage = error instanceof Error ? error.message : "Connection failed";
    const message = credential ? rawMessage.split(credential).join("[redacted]") : rawMessage;
    if (providerId) {
      await db
        .update(providers)
        .set({ lastTestStatus: "failed", lastTestError: message.slice(0, 1200), lastTestedAt: new Date() })
        .where(eq(providers.id, providerId));
    }
    return NextResponse.json({ error: message }, { status: 400 });
  }
}
