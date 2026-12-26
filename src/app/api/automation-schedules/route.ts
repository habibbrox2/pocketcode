import { NextRequest, NextResponse } from "next/server";
import { eq, sql } from "drizzle-orm";
import { db } from "@/db";
import { automationSchedules, projects, connectors } from "@/db/schema";
import { apiError, requiredString } from "@/lib/http";
import { formatCron, parseCron } from "@/lib/automation-utils";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

export async function GET(request: NextRequest) {
  try {
    const { searchParams } = new URL(request.url);
    const activeOnly = searchParams.get("active") === "true";

    const where = activeOnly
      ? sql`${automationSchedules.isActive} = true`
      : undefined;

    const all = await db.select().from(automationSchedules).where(where);
    return NextResponse.json({ schedules: all });
  } catch (error) { return apiError(error); }
}

export async function POST(request: NextRequest) {
  try {
    const body = await request.json() as Record<string, unknown>;
    const name = requiredString(body.name, "Schedule name", 80);
    const description = typeof body.description === "string" ? body.description.slice(0, 500) : "";
    const cronExpression = typeof body.cronExpression === "string" ? body.cronExpression.trim() : "* * * * *";
    const isActive = typeof body.isActive === "boolean" ? body.isActive : false;
    const projectId = body.projectId ? String(body.projectId) : null;
    const connectorId = body.connectorId ? String(body.connectorId) : null;

    // Validate cron expression format
    if (!/^(\*|[0-9]|[\*\/\-\,\]+])+\s+(\*|[0-9]|[\*\/\-\,\]+])+\s+(\*|[0-9]|[\*\/\-\,\]+])+\s+(\*|[0-9]|[\*\/\-\,\]+])+\s+(\*|[0-9]|[\*\/\-\,\]+])+$/.test(cronExpression)) {
      return NextResponse.json(
        { error: "Invalid cron expression format. Use standard 5-field cron (min hour day month weekday)." },
        { status: 400 }
      );
    }

    const [row] = await db.insert(automationSchedules).values({
      name,
      description,
      cronExpression,
      isActive,
      projectId: projectId ? projectId === "" ? null : projectId : undefined,
      connectorId: connectorId ? connectorId === "" ? null : connectorId : undefined,
    }).returning();

    return NextResponse.json({ schedule: row });
  } catch (error) { return apiError(error); }
}

export async function PATCH(request: NextRequest) {
  try {
    const body = await request.json() as Record<string, unknown>;
    const id = requiredString(body.id, "Schedule ID", 80);
    const values: Partial<typeof automationSchedules.$inferInsert> = { updatedAt: new Date() };

    if (typeof body.name === "string") values.name = requiredString(body.name, "Schedule name", 80);
    if (typeof body.description === "string") values.description = body.description.slice(0, 500);
    if (typeof body.cronExpression === "string") {
      values.cronExpression = body.cronExpression.trim();
      // Validate cron expression format
      if (!/^(\*|[0-9]|[\*\/\-\,\]+])+\s+(\*|[0-9]|[\*\/\-\,\]+])+\s+(\*|[0-9]|[\*\/\-\,\]+])+\s+(\*|[0-9]|[\*\/\-\,\]+])+\s+(\*|[0-9]|[\*\/\-\,\]+])+$/.test(values.cronExpression as string)) {
        return NextResponse.json(
          { error: "Invalid cron expression format." },
          { status: 400 }
        );
      }
    }
    if (typeof body.isActive === "boolean") values.isActive = body.isActive;
    if (typeof body.projectId === "string") values.projectId = body.projectId === "" ? null : body.projectId;
    if (typeof body.connectorId === "string") values.connectorId = body.connectorId === "" ? null : body.connectorId;

    const [row] = await db.update(automationSchedules).set(values).where(eq(automationSchedules.id, id)).returning();
    return NextResponse.json({ schedule: row });
  } catch (error) { return apiError(error); }
}

export async function DELETE(request: NextRequest) {
  try {
    const id = requiredString(request.nextUrl.searchParams.get("id"), "Schedule ID", 80);
    await db.delete(automationSchedules).where(eq(automationSchedules.id, id));
    return NextResponse.json({ ok: true });
  } catch (error) { return apiError(error); }
}