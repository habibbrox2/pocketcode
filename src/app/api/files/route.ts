import { NextRequest, NextResponse } from "next/server";
import { and, eq } from "drizzle-orm";
import { db } from "@/db";
import { projectFiles, projects } from "@/db/schema";
import { apiError, requiredString, readJsonBody } from "@/lib/http";
import { fileDTO } from "@/lib/records";
import { getBootstrap } from "@/lib/workspace";

export const dynamic = "force-dynamic";

function safePath(value: unknown) {
  const path = requiredString(value, "File path", 240).replace(/\\/g, "/").replace(/^\.\//, "");
  if (path.startsWith("/") || path.split("/").includes("..") || path.includes("\0")) {
    throw new Error("File paths must stay inside the project root.");
  }
  return path;
}

export async function POST(request: NextRequest) {
  try {
    const body = (await readJsonBody(request, 4000000)) as { projectId?: string; path?: string; content?: string };
    const projectId = requiredString(body.projectId, "Project ID", 80);
    const path = safePath(body.path);
    if (body.content !== undefined && typeof body.content !== "string") throw new Error("File content must be a string.");
    const content = typeof body.content === "string" ? body.content : "";
    if (content.length > 1_000_000) throw new Error("Keep virtual files under 1 MB.");
    const [project] = await db.select({ id: projects.id }).from(projects).where(eq(projects.id, projectId)).limit(1);
    if (!project) throw new Error("Project not found.");
    const [file] = await db.insert(projectFiles).values({ projectId, path, content }).returning();
    return NextResponse.json({ file: fileDTO(file), workspace: await getBootstrap() }, { status: 201 });
  } catch (error) {
    return apiError(error);
  }
}

export async function PUT(request: NextRequest) {
  try {
    const body = (await readJsonBody(request, 4000000)) as {
      fileId?: string;
      content?: string;
      expectedUpdatedAt?: string;
    };
    const fileId = requiredString(body.fileId, "File ID", 80);
    if (typeof body.content !== "string") throw new Error("File content must be a string.");
    if (body.content.length > 1_000_000) throw new Error("Keep virtual files under 1 MB.");
    const [current] = await db.select().from(projectFiles).where(eq(projectFiles.id, fileId)).limit(1);
    if (!current) throw new Error("File not found.");
    if (body.expectedUpdatedAt && current.updatedAt.toISOString() !== body.expectedUpdatedAt) {
      return NextResponse.json(
        { error: "This file changed after you opened it. Reload the latest version before saving." },
        { status: 409 },
      );
    }
    const [file] = await db
      .update(projectFiles)
      .set({ content: body.content, updatedAt: new Date() })
      .where(and(eq(projectFiles.id, fileId), eq(projectFiles.projectId, current.projectId)))
      .returning();
    return NextResponse.json({ file: fileDTO(file) });
  } catch (error) {
    return apiError(error);
  }
}
