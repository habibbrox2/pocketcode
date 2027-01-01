import { NextRequest, NextResponse } from "next/server";
import { executeReadTool } from "@/lib/harness-tools";
import { apiError, requiredString, readJsonBody } from "@/lib/http";

export const dynamic = "force-dynamic";

export async function POST(request: NextRequest) {
  try {
    const body = (await readJsonBody(request, 256000)) as { projectId?: string; paths?: string[] };
    const projectId = requiredString(body.projectId, "Project ID", 80);
    const paths = Array.isArray(body.paths) ? body.paths.filter((path): path is string => typeof path === "string") : undefined;
    const output = await executeReadTool(projectId, "run_checks", paths ? { paths } : {});
    return NextResponse.json({ output, checkedAt: new Date().toISOString() });
  } catch (error) {
    return apiError(error);
  }
}
