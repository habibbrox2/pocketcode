import { NextRequest, NextResponse } from "next/server";
import { retryRun } from "@/lib/agent";
import { apiError, requiredString, readJsonBody } from "@/lib/http";
import { getBootstrap } from "@/lib/workspace";

export const dynamic = "force-dynamic";
export const maxDuration = 300;

export async function POST(request: NextRequest) {
  try {
    const body = (await readJsonBody(request, 64000)) as { runId?: string; sessionId?: string };
    const runId = requiredString(body.runId, "Run ID", 80);
    const sessionId = requiredString(body.sessionId, "Session ID", 80);
    const result = await retryRun(runId, sessionId);
    const workspace = await getBootstrap(sessionId);
    return NextResponse.json({ result, workspace });
  } catch (error) {
    return apiError(error);
  }
}
