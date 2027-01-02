import { NextRequest, NextResponse } from "next/server";
import { startAgentRun } from "@/lib/agent";
import { apiError, requiredString, readJsonBody } from "@/lib/http";
import { getBootstrap } from "@/lib/workspace";

export const dynamic = "force-dynamic";
export const maxDuration = 300;

export async function POST(request: NextRequest) {
  try {
    const body = (await readJsonBody(request, 16000000)) as { sessionId?: string; prompt?: string; mode?: string; attachments?: Array<{ name?: string; mime?: string; data?: string; size?: number }> };
    const sessionId = requiredString(body.sessionId, "Session ID", 80);
    const prompt = requiredString(body.prompt, "Task", 20_000);
    const attachments = (body.attachments ?? []).slice(0, 3).map((item) => ({
      name: String(item.name ?? "image").slice(0, 160),
      mime: String(item.mime ?? ""),
      data: String(item.data ?? "").replace(/^data:[^;]+;base64,/, ""),
      size: Number(item.size ?? 0),
    }));
    if (attachments.some((item) => !["image/jpeg", "image/png", "image/webp", "image/gif"].includes(item.mime) || !/^[A-Za-z0-9+/=]+$/.test(item.data))) {
      throw new Error("Attachments must be valid JPEG, PNG, WebP, or GIF images.");
    }
    if (body.mode !== undefined && body.mode !== "fast" && body.mode !== "reasoning" && body.mode !== "direct") {
      throw new Error("Mode must be fast, reasoning, or direct.");
    }
    const result = await startAgentRun(sessionId, prompt, attachments, body.mode === "fast" || body.mode === "reasoning" ? body.mode : "direct");
    const workspace = await getBootstrap(sessionId);
    return NextResponse.json({ result, workspace });
  } catch (error) {
    return apiError(error);
  }
}
