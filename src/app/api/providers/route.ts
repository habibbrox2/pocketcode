import { NextRequest, NextResponse } from "next/server";
import { db } from "@/db";
import { providers } from "@/db/schema";
import { apiError, requiredString, readJsonBody } from "@/lib/http";
import { providerDTO } from "@/lib/records";
import { encryptSecret, secretHint } from "@/lib/secrets";
import { validateBaseUrl } from "@/lib/provider";
import { getBootstrap } from "@/lib/workspace";

export const dynamic = "force-dynamic";

export async function POST(request: NextRequest) {
  try {
    const body = (await readJsonBody(request, 128000)) as Record<string, unknown>;
    const protocol = body.protocol === "anthropic" ? "anthropic" : "openai";
    const apiKey = typeof body.apiKey === "string" ? body.apiKey.trim() : "";
    const existing = await db.select({ id: providers.id, isActive: providers.isActive }).from(providers);
    const maxTokens = Math.min(64_000, Math.max(128, Number(body.maxTokens) || 4096));
    const temperature = Math.min(2, Math.max(0, Number(body.temperature) || 0));
    const name = requiredString(body.name, "Provider name", 80);
    const baseUrl = validateBaseUrl(requiredString(body.baseUrl, "Base URL", 500));
    const requestedModels = Array.isArray(body.models)
      ? body.models.map((item) => String(item).trim()).filter(Boolean)
      : [];
    if (requestedModels.length > 20) throw new Error("Add at most 20 models per provider save.");
    const modelList = requestedModels.length
      ? Array.from(new Set(requestedModels))
      : [requiredString(body.model, "Model", 160)];
    if (modelList.some((model) => model.length > 160)) throw new Error("Model identifiers must be under 160 characters.");
    const encrypted = encryptSecret(apiKey);
    const hint = secretHint(apiKey);
    const hasActive = existing.some((item) => item.isActive);
    const inserted = await db
      .insert(providers)
      .values(modelList.map((model, index) => ({
        name,
        protocol,
        baseUrl,
        model,
        apiKeyEncrypted: encrypted,
        keyHint: hint,
        isActive: !hasActive && index === 0,
        maxTokens: Math.round(maxTokens),
        temperature,
      })))
      .returning();
    const provider = inserted[0];
    if (!provider) throw new Error("Provider could not be created.");
    const workspace = await getBootstrap();
    return NextResponse.json({ provider: providerDTO(provider), providers: inserted.map(providerDTO), workspace }, { status: 201 });
  } catch (error) {
    return apiError(error);
  }
}
