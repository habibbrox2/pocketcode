import { NextRequest, NextResponse } from "next/server";
import { createSession } from "@/lib/agent";
import { apiError, requiredString, readJsonBody } from "@/lib/http";
import { getBootstrap } from "@/lib/workspace";

export const dynamic = "force-dynamic";

export async function POST(request: NextRequest) {
  try {
    const body = (await readJsonBody(request, 64000)) as { projectId?: string; providerId?: string };
    // projectId is optional: omitting it creates a project-less
    // standalone chat session (stored with projectId = null).
    const projectId = body.projectId?.trim() ? requiredString(body.projectId, "Project ID", 80) : null;
    const session = await createSession(projectId, body.providerId);
    const workspace = await getBootstrap(session.id);
    return NextResponse.json({ sessionId: session.id, workspace }, { status: 201 });
  } catch (error) {
    return apiError(error);
  }
}
