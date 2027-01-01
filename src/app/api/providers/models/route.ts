import { NextRequest, NextResponse } from "next/server";
import { eq } from "drizzle-orm";
import { db } from "@/db";
import { providers } from "@/db/schema";
import { apiError, readJsonBody } from "@/lib/http";
import { fetchProviderModels } from "@/lib/provider-models";
import { decryptSecret } from "@/lib/secrets";
import type { ProviderProtocol } from "@/lib/types";

export const dynamic = "force-dynamic";

export async function POST(request: NextRequest) {
  let credential = "";
  try {
    const body = (await readJsonBody(request, 64000)) as {
      providerId?: string;
      protocol?: string;
      baseUrl?: string;
      apiKey?: string;
    };
    const providerId = typeof body.providerId === "string" ? body.providerId : undefined;
    const stored = providerId
      ? (await db.select().from(providers).where(eq(providers.id, providerId)).limit(1))[0]
      : undefined;
    if (providerId && !stored) throw new Error("Provider not found.");
    const apiKey = typeof body.apiKey === "string" && body.apiKey.trim()
      ? body.apiKey.trim()
      : decryptSecret(stored?.apiKeyEncrypted ?? null);
    credential = apiKey;
    const protocol: ProviderProtocol = (body.protocol ?? stored?.protocol) === "anthropic" ? "anthropic" : "openai";
    const baseUrl = String(body.baseUrl ?? stored?.baseUrl ?? "").trim();
    if (!baseUrl) throw new Error("Base URL is required to fetch models.");
    const models = await fetchProviderModels({ protocol, baseUrl, apiKey });
    return NextResponse.json({ models });
  } catch (error) {
    const rawMessage = error instanceof Error ? error.message : "Could not fetch models";
    const message = credential ? rawMessage.split(credential).join("[redacted]") : rawMessage;
    return apiError(new Error(message));
  }
}
