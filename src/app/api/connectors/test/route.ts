import { NextRequest, NextResponse } from "next/server";
import { eq } from "drizzle-orm";
import { db } from "@/db";
import { connectors } from "@/db/schema";
import { connectorDTO, discoverConnector } from "@/lib/connectors";
import { apiError, requiredString, readJsonBody } from "@/lib/http";
import { decryptSecret } from "@/lib/secrets";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

export async function POST(request: NextRequest) {
  let id = "";
  let credential = "";
  try {
    const body = await readJsonBody(request, 64000) as { id?: string };
    id = requiredString(body.id, "Connector ID", 80);
    const [row] = await db.select().from(connectors).where(eq(connectors.id, id)).limit(1);
    if (!row) throw new Error("Connector not found.");
    credential = decryptSecret(row.tokenEncrypted);
    const result = await discoverConnector(row);
    const [updated] = await db.update(connectors).set({
      status: "connected",
      tools: result.tools,
      lastError: null,
      lastTestedAt: new Date(),
      updatedAt: new Date(),
    }).where(eq(connectors.id, id)).returning();
    return NextResponse.json({ connector: connectorDTO(updated), serverInfo: result.serverInfo });
  } catch (error) {
    const rawMessage = error instanceof Error ? error.message : "Discovery failed";
    const message = credential ? rawMessage.split(credential).join("[redacted]") : rawMessage;
    if (id) {
      const [updated] = await db.update(connectors).set({ status: "failed", lastError: message.slice(0, 1200), lastTestedAt: new Date() }).where(eq(connectors.id, id)).returning();
      return NextResponse.json({ error: message, connector: updated ? connectorDTO(updated) : null }, { status: 400 });
    }
    return apiError(error);
  }
}
