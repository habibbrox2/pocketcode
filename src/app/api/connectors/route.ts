import { NextRequest, NextResponse } from "next/server";
import { eq } from "drizzle-orm";
import { db } from "@/db";
import { connectors } from "@/db/schema";
import { connectorDTO, discoverConnector, validateConnectorUrl } from "@/lib/connectors";
import { apiError, requiredString, readJsonBody } from "@/lib/http";
import { encryptSecret, secretHint } from "@/lib/secrets";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

export async function POST(request: NextRequest) {
  try {
    const body = await readJsonBody(request, 64000) as Record<string, unknown>;
    const url = validateConnectorUrl(requiredString(body.url, "MCP endpoint", 500));
    const token = typeof body.token === "string" ? body.token.trim() : "";
    const [row] = await db.insert(connectors).values({
      name: requiredString(body.name, "Connector name", 80),
      description: typeof body.description === "string" ? body.description.slice(0, 500) : "Custom remote MCP connector",
      url,
      category: typeof body.category === "string" ? body.category.slice(0, 60) : "Custom",
      tokenEncrypted: encryptSecret(token),
      keyHint: secretHint(token),
    }).returning();
    return NextResponse.json({ connector: connectorDTO(row) }, { status: 201 });
  } catch (error) { return apiError(error); }
}

export async function PATCH(request: NextRequest) {
  try {
    const body = await readJsonBody(request, 64000) as Record<string, unknown>;
    const id = requiredString(body.id, "Connector ID", 80);
    const [current] = await db.select().from(connectors).where(eq(connectors.id, id)).limit(1);
    if (!current) throw new Error("Connector not found.");
    const values: Partial<typeof connectors.$inferInsert> = { updatedAt: new Date() };
    if (typeof body.enabled === "boolean") values.enabled = body.enabled;
    if (typeof body.name === "string") values.name = requiredString(body.name, "Connector name", 80);
    if (typeof body.url === "string") {
      values.url = validateConnectorUrl(requiredString(body.url, "MCP endpoint", 500));
      values.status = "untested";
    }
    if (typeof body.token === "string" && body.token.trim()) {
      values.tokenEncrypted = encryptSecret(body.token.trim());
      values.keyHint = secretHint(body.token.trim());
      values.status = "untested";
    }
    const [row] = await db.update(connectors).set(values).where(eq(connectors.id, id)).returning();
    return NextResponse.json({ connector: connectorDTO(row) });
  } catch (error) { return apiError(error); }
}

export async function DELETE(request: NextRequest) {
  try {
    const id = requiredString(request.nextUrl.searchParams.get("id"), "Connector ID", 80);
    await db.delete(connectors).where(eq(connectors.id, id));
    return NextResponse.json({ ok: true });
  } catch (error) { return apiError(error); }
}
