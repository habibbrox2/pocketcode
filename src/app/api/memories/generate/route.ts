import { NextRequest, NextResponse } from "next/server";
import { desc, eq } from "drizzle-orm";
import { db } from "@/db";
import { messages, memories, providers, sessions } from "@/db/schema";
import { callProvider } from "@/lib/provider";
import { decryptSecret } from "@/lib/secrets";
import { getAppPreferences } from "@/lib/preferences-store";
import { apiError, requiredString, readJsonBody } from "@/lib/http";

export const dynamic = "force-dynamic";
export const maxDuration = 90;

export async function POST(request: NextRequest) {
  try {
    const body = await readJsonBody(request, 64000) as { sessionId?: string };
    const sessionId = requiredString(body.sessionId, "Session ID", 80);
    const [session] = await db.select().from(sessions).where(eq(sessions.id, sessionId)).limit(1);
    if (!session?.providerId) throw new Error("Connect a provider to generate memory.");
    const [provider] = await db.select().from(providers).where(eq(providers.id, session.providerId)).limit(1);
    if (!provider) throw new Error("Provider not found.");
    const transcript = await db.select().from(messages).where(eq(messages.sessionId, sessionId)).orderBy(desc(messages.sequence)).limit(40);
    const usable = transcript.reverse().filter((message) => message.role !== "tool").map((message) => `${message.role}: ${message.content}`).join("\n\n").slice(0, 40_000);
    if (!usable) throw new Error("This session has no conversation to summarize.");
    const preferences = await getAppPreferences();
    const reply = await callProvider({
      protocol: provider.protocol === "anthropic" ? "anthropic" : "openai",
      baseUrl: provider.baseUrl,
      model: provider.model,
      apiKey: decryptSecret(provider.apiKeyEncrypted),
      maxTokens: 900,
      temperature: 0,
    }, {
      system: `Extract durable user preferences and project facts for future coding sessions. Return ONLY a JSON array of 0-5 concise strings. Do not include secrets, access tokens, transient task details, or assumptions. ${preferences.sensitiveMemory ? "The user explicitly permits sensitive topics when they are durable and relevant." : "Exclude health, religion, political views, and other sensitive personal topics."} If nothing is durable, return [].`,
      messages: [{ role: "user", content: usable }],
      maxTokens: 900,
    });
    let extracted: unknown;
    try { extracted = JSON.parse(reply.text.replace(/^```(?:json)?\s*|\s*```$/g, "")); }
    catch { throw new Error("The model did not return a valid memory array. No memories were saved."); }
    if (!Array.isArray(extracted)) throw new Error("The model did not return a memory array.");
    const items = extracted.filter((item): item is string => typeof item === "string" && item.trim().length > 2).slice(0, 5).map((item) => item.trim().slice(0, 1200));
    if (items.length) await db.insert(memories).values(items.map((content) => ({ content, source: `session:${sessionId}` })));
    return NextResponse.json({ saved: items.length, memories: await db.select().from(memories) });
  } catch (error) { return apiError(error); }
}
