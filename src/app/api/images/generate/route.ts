import { NextRequest, NextResponse } from "next/server";
import { generateImageMessage } from "@/lib/agent";
import { apiError, HttpError, readJsonBody, requiredString } from "@/lib/http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * POST /api/images/generate { sessionId, prompt, model?, size? }
 * Direct "Generate image" from the chat composer: calls the session
 * provider's images endpoint and stores the result as an assistant message
 * with the image attached, so it renders inline in the chat UI.
 */
export async function POST(request: NextRequest) {
  try {
    const body = (await readJsonBody(request, 64000)) as {
      sessionId?: string;
      prompt?: string;
      model?: string;
      size?: string;
    };
    const sessionId = requiredString(body.sessionId, "Session ID", 80);
    const prompt = requiredString(body.prompt, "Prompt", 2000);
    const model = typeof body.model === "string" && body.model.trim() ? body.model.trim().slice(0, 80) : undefined;
    const size = typeof body.size === "string" ? body.size : undefined;
    const message = await generateImageMessage({ sessionId, prompt, model, size });
    return NextResponse.json({ message });
  } catch (error) {
    if (error instanceof Error && /session not found/i.test(error.message)) {
      return apiError(new HttpError("Session not found.", 404));
    }
    return apiError(error);
  }
}
