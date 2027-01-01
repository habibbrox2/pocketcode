import { NextRequest, NextResponse } from "next/server";
import { resolveRunActions } from "@/lib/agent";
import { apiError, requiredString, readJsonBody } from "@/lib/http";
import { getBootstrap } from "@/lib/workspace";

export const dynamic = "force-dynamic";
export const maxDuration = 300;

export async function POST(request: NextRequest) {
  try {
    const body = (await readJsonBody(request, 256000)) as {
      runId?: string;
      sessionId?: string;
      decisions?: Record<string, "approved" | "rejected">;
    };
    const runId = requiredString(body.runId, "Run ID", 80);
    const sessionId = requiredString(body.sessionId, "Session ID", 80);
    if (!body.decisions || typeof body.decisions !== "object") {
      throw new Error("A decision is required for every pending action.");
    }
    const result = await resolveRunActions(runId, body.decisions, sessionId);
    const workspace = await getBootstrap(sessionId);
    return NextResponse.json({ result, workspace });
  } catch (error) {
    return apiError(error);
  }
}
