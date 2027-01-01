import { NextRequest, NextResponse } from "next/server";
import { eq } from "drizzle-orm";
import { db } from "@/db";
import { projectFiles, projects } from "@/db/schema";
import { createSession } from "@/lib/agent";
import { apiError, requiredString, readJsonBody } from "@/lib/http";
import { getBootstrap } from "@/lib/workspace";

export const dynamic = "force-dynamic";

export async function POST(request: NextRequest) {
  try {
    const body = await readJsonBody(request, 64000) as { name?: string; description?: string; providerId?: string };
    const name = requiredString(body.name, "Project name", 80);
    const baseSlug = name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 48) || "project";
    const slug = `${baseSlug}-${Date.now().toString(36).slice(-5)}`;
    const [project] = await db.insert(projects).values({
      name,
      slug,
      rootPath: `/workspace/${slug}`,
      description: typeof body.description === "string" && body.description.trim() ? body.description.trim().slice(0, 600) : "A new virtual coding workspace with explicit, human-approved tools.",
    }).returning();
    await db.insert(projectFiles).values([
      { projectId: project.id, path: "README.md", content: `# ${name}\n\n${project.description}\n\n## Getting started\n\nConnect a model provider and give the agent a grounded task. Inspect files before editing and review every proposed mutation.\n` },
      { projectId: project.id, path: "CLAUDE.md", content: "# Project instructions\n\nRead before editing. Keep changes focused. Run the available deterministic checks after modifications and state any validation that still requires external CI.\n" },
      { projectId: project.id, path: "notes/architecture.md", content: `# Architecture notes\n\n- Project root: ${project.rootPath}\n- Created: ${new Date().toISOString()}\n- Execution: virtual filesystem with approval-gated mutations\n` },
    ]);
    const session = await createSession(project.id, body.providerId);
    return NextResponse.json({ project, sessionId: session.id, workspace: await getBootstrap(session.id) }, { status: 201 });
  } catch (error) { return apiError(error); }
}

export async function PATCH(request: NextRequest) {
  try {
    const body = await readJsonBody(request, 64000) as { id?: string; isPinned?: boolean; name?: string; description?: string };
    const id = requiredString(body.id, "Project ID", 80);
    const values: Partial<typeof projects.$inferInsert> = { updatedAt: new Date() };
    if (typeof body.isPinned === "boolean") values.isPinned = body.isPinned;
    if (typeof body.name === "string") values.name = requiredString(body.name, "Project name", 80);
    if (typeof body.description === "string") values.description = body.description.slice(0, 600);
    const [project] = await db.update(projects).set(values).where(eq(projects.id, id)).returning();
    if (!project) throw new Error("Project not found.");
    return NextResponse.json({ project, workspace: await getBootstrap() });
  } catch (error) { return apiError(error); }
}

export async function DELETE(request: NextRequest) {
  try {
    const id = requiredString(request.nextUrl.searchParams.get("id"), "Project ID", 80);
    // Files and sessions cascade from the projects row (see db/schema.ts).
    const [project] = await db.delete(projects).where(eq(projects.id, id)).returning();
    if (!project) throw new Error("Project not found.");
    return NextResponse.json({ ok: true, workspace: await getBootstrap() });
  } catch (error) { return apiError(error); }
}
