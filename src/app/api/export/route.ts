import { NextRequest, NextResponse } from "next/server";
import { getBootstrap } from "@/lib/workspace";
import { apiError } from "@/lib/http";
import { assistantLabel } from "@/lib/assistant-label";

export const dynamic = "force-dynamic";

function safeFilename(value: string) {
  return value.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 60) || "session";
}

export async function GET(request: NextRequest) {
  try {
    const sessionId = request.nextUrl.searchParams.get("sessionId");
    if (!sessionId) throw new Error("Session ID is required.");
    const format = request.nextUrl.searchParams.get("format") === "markdown" ? "markdown" : "json";
    const workspace = await getBootstrap(sessionId);
    const session = workspace.activeSession;
    if (!session || session.id !== sessionId) throw new Error("Session not found.");
    const project = workspace.projects.find((item) => item.id === session.projectId);
    const provider = workspace.providers.find((item) => item.id === session.providerId);
    const replyLabel = assistantLabel(provider);
    const filename = safeFilename(session.title);
    if (format === "json") {
      return new NextResponse(
        JSON.stringify({ exportedAt: new Date().toISOString(), project, session }, null, 2),
        {
          headers: {
            "content-type": "application/json; charset=utf-8",
            "content-disposition": `attachment; filename="${filename}.json"`,
          },
        },
      );
    }
    const lines = [
      `# ${session.title}`,
      "",
      `Project: ${project?.name ?? session.projectId}`,
      `Model: ${session.model || "Not selected"}`,
      `Exported: ${new Date().toISOString()}`,
      "",
      "## Conversation",
      "",
    ];
    for (const message of session.messages ?? []) {
      if (message.role === "tool") {
        lines.push(`### Tool: ${message.toolName ?? "unknown"} (${message.status})`, "", "```json", JSON.stringify(message.toolInput ?? {}, null, 2), "```", "", "```text", message.toolOutput ?? "No output", "```", "");
      } else {
        lines.push(`### ${message.role === "user" ? "You" : replyLabel}`, "", message.content, "");
      }
    }
    lines.push("## Runs", "");
    for (const run of session.runs ?? []) {
      lines.push(`- ${run.startedAt} — ${run.status}; ${run.steps} steps; ${run.inputTokens} input / ${run.outputTokens} output tokens${run.error ? `; ${run.error}` : ""}`);
    }
    return new NextResponse(lines.join("\n"), {
      headers: {
        "content-type": "text/markdown; charset=utf-8",
        "content-disposition": `attachment; filename="${filename}.md"`,
      },
    });
  } catch (error) {
    return apiError(error);
  }
}
