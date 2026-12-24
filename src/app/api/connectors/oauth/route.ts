import { NextRequest, NextResponse } from "next/server";
import { db } from "@/db";
import { connectors } from "@/db/schema";
import { connectorDTO } from "@/lib/connectors";
import { exchangeOAuthCode, startOAuth } from "@/lib/connector-remote";
import { apiError, requiredString } from "@/lib/http";
import { encryptSecret, secretHint } from "@/lib/secrets";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

function endpointUrl(value: unknown, label = "MCP endpoint"): string {
  const url = new URL(requiredString(value as string, label, 500));
  if (!["http:", "https:"].includes(url.protocol)) throw new Error("Endpoint must use HTTP or HTTPS.");
  return url.toString();
}

export async function POST(request: NextRequest) {
  try {
    const body = (await request.json()) as Record<string, unknown>;
    const action = requiredString(body.action, "OAuth action", 20);
    if (action === "start") {
      const clientId = typeof body.clientId === "string" && body.clientId.trim() ? body.clientId.trim() : undefined;
      const redirectUri = typeof body.redirectUri === "string" && body.redirectUri.trim() ? body.redirectUri.trim() : undefined;
      const started = await startOAuth({ endpoint: endpointUrl(body.endpoint), redirectUri, clientId });
      return NextResponse.json(started);
    }
    if (action === "complete") {
      const tokenEndpoint = endpointUrl(body.tokenEndpoint, "Token endpoint");
      const accessToken = await exchangeOAuthCode({
        code: requiredString(body.code, "Authorization code", 2000),
        codeVerifier: requiredString(body.codeVerifier, "PKCE verifier", 200),
        clientId: requiredString(body.clientId, "OAuth client ID", 500),
        tokenEndpoint,
        redirectUri: typeof body.redirectUri === "string" ? body.redirectUri : undefined,
      });
      const [row] = await db.insert(connectors).values({
        name: requiredString(body.name, "Connector name", 80),
        description: typeof body.description === "string" ? body.description.slice(0, 500) : "OAuth-connected remote MCP connector",
        url: endpointUrl(body.endpoint),
        category: typeof body.category === "string" && body.category.trim() ? body.category.slice(0, 60) : "Custom",
        tokenEncrypted: encryptSecret(accessToken),
        keyHint: secretHint(accessToken),
      }).returning();
      return NextResponse.json({ connector: connectorDTO(row) }, { status: 201 });
    }
    throw new Error("Unknown OAuth action.");
  } catch (error) {
    return apiError(error);
  }
}
