import { NextRequest, NextResponse } from "next/server";
import { db } from "@/db";
import { providers } from "@/db/schema";
import { apiError, requiredString } from "@/lib/http";
import { providerDTO } from "@/lib/records";
import { encryptSecret, secretHint } from "@/lib/secrets";
import { validateBaseUrl } from "@/lib/provider";
import { getBootstrap } from "@/lib/workspace";

export const dynamic = "force-dynamic";

export async function POST(request: NextRequest) {
  try {
    const body = (await request.json()) as Record<string, unknown>;
    const protocol = body.protocol === "anthropic" ? "anthropic" : "openai";
    const apiKey = typeof body.apiKey === "string" ? body.apiKey.trim() : "";
    const existing = await db.select({ id: providers.id, isActive: providers.isActive }).from(providers);
    const maxTokens = Math.min(64_000, Math.max(128, Number(body.maxTokens) || 4096));
    const temperature = Math.min(2, Math.max(0, Number(body.temperature) || 0));
    const [provider] = await db
      .insert(providers)
      .values({
        name: requiredString(body.name, "Provider name", 80),
        protocol,
        baseUrl: validateBaseUrl(requiredString(body.baseUrl, "Base URL", 500)),
        model: requiredString(body.model, "Model", 160),
        apiKeyEncrypted: encryptSecret(apiKey),
        keyHint: secretHint(apiKey),
        isActive: !existing.some((item) => item.isActive),
        maxTokens: Math.round(maxTokens),
        temperature,
      })
      .returning();
    const workspace = await getBootstrap();
    return NextResponse.json({ provider: providerDTO(provider), workspace }, { status: 201 });
  } catch (error) {
    return apiError(error);
  }
}
