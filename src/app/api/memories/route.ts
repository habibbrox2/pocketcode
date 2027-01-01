import { NextRequest, NextResponse } from "next/server";
import { asc, eq } from "drizzle-orm";
import { db } from "@/db";
import { memories } from "@/db/schema";
import { apiError, requiredString, readJsonBody } from "@/lib/http";

export const dynamic = "force-dynamic";

export async function POST(request: NextRequest) {
  try {
    const body = await readJsonBody(request, 64000) as { content?: string };
    const content = requiredString(body.content, "Memory", 1200);
    const [memory] = await db.insert(memories).values({ content }).returning();
    return NextResponse.json({ memory }, { status: 201 });
  } catch (error) { return apiError(error); }
}

export async function PATCH(request: NextRequest) {
  try {
    const body = await readJsonBody(request, 64000) as { id?: string; content?: string };
    const id = requiredString(body.id, "Memory ID", 80);
    const content = requiredString(body.content, "Memory", 1200);
    const [memory] = await db.update(memories).set({ content, updatedAt: new Date() }).where(eq(memories.id, id)).returning();
    if (!memory) throw new Error("Memory not found.");
    return NextResponse.json({ memory });
  } catch (error) { return apiError(error); }
}

export async function DELETE(request: NextRequest) {
  try {
    const id = requiredString(request.nextUrl.searchParams.get("id"), "Memory ID", 80);
    await db.delete(memories).where(eq(memories.id, id));
    const remaining = await db.select().from(memories).orderBy(asc(memories.createdAt));
    return NextResponse.json({ memories: remaining });
  } catch (error) { return apiError(error); }
}
