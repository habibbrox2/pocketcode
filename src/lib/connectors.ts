import { and, asc, eq } from "drizzle-orm";
import { db } from "@/db";
import { connectors } from "@/db/schema";
import type { ConnectorDTO, ConnectorToolDTO } from "./types";
import { decryptSecret } from "./secrets";
import type { ProviderTool } from "./provider";
import { assertOutboundUrl, fetchOutbound, privateOutboundAllowed, signalWithTimeout } from "./url-security";



type ConnectorRow = typeof connectors.$inferSelect;
type RPCResponse = {
  jsonrpc?: string;
  id?: string | number;
  result?: Record<string, unknown>;
  error?: { code?: number; message?: string; data?: unknown };
};

function connectorDTO(row: ConnectorRow): ConnectorDTO {
  return {
    id: row.id,
    name: row.name,
    description: row.description,
    url: row.url,
    category: row.category,
    hasToken: Boolean(row.tokenEncrypted),
    keyHint: row.keyHint,
    enabled: row.enabled,
    status: row.status,
    tools: row.tools.map((tool) => ({
      name: String(tool.name ?? "tool"),
      description: String(tool.description ?? "Remote MCP tool"),
      inputSchema: (tool.inputSchema && typeof tool.inputSchema === "object" ? tool.inputSchema : { type: "object" }) as Record<string, unknown>,
      readOnly: tool.readOnly === true,
    })),
    lastError: row.lastError,
    lastTestedAt: row.lastTestedAt?.toISOString() ?? null,
  };
}

export { connectorDTO };

function parseRPC(body: string): RPCResponse {
  try {
    return JSON.parse(body) as RPCResponse;
  } catch {
    const dataLines = body.split("\n").filter((line) => line.startsWith("data:")).map((line) => line.slice(5).trim());
    for (const line of dataLines.reverse()) {
      try { return JSON.parse(line) as RPCResponse; } catch { /* Try the preceding event. */ }
    }
    throw new Error(`Connector returned an unreadable response: ${body.slice(0, 240)}`);
  }
}

export function validateConnectorUrl(value: string, label = "MCP endpoint") {
  return assertOutboundUrl(value, {
    allowPrivate: privateOutboundAllowed("connector"),
    label,
  }).toString();
}

async function readBoundedText(response: Response, maximumBytes = 2_000_000): Promise<string> {
  const declared = Number(response.headers.get("content-length") ?? "");
  if (Number.isFinite(declared) && declared > maximumBytes) {
    throw new Error(`Connector response exceeds the ${maximumBytes.toLocaleString()} byte limit.`);
  }
  if (!response.body) return "";
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > maximumBytes) {
      await reader.cancel();
      throw new Error(`Connector response exceeds the ${maximumBytes.toLocaleString()} byte limit.`);
    }
    chunks.push(value);
  }
  const combined = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    combined.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return new TextDecoder().decode(combined);
}

async function rpc(row: ConnectorRow, method: string, params: Record<string, unknown>, id: number | null, sessionId?: string, callerSignal?: AbortSignal) {
  const token = decryptSecret(row.tokenEncrypted);
  const { signal, cleanup } = signalWithTimeout(callerSignal, 25_000);
  try {
    const response = await fetchOutbound(validateConnectorUrl(row.url), {
      method: "POST",
      headers: {
        "content-type": "application/json",
        accept: "application/json, text/event-stream",
        ...(token ? { authorization: `Bearer ${token}` } : {}),
        ...(sessionId ? { "mcp-session-id": sessionId, "mcp-protocol-version": "2025-03-26" } : {}),
      },
      body: JSON.stringify({ jsonrpc: "2.0", ...(id === null ? {} : { id }), method, params }),
      signal,
      cache: "no-store",
    }, {
      allowPrivate: privateOutboundAllowed("connector"),
      label: "MCP endpoint",
    });
    const body = await readBoundedText(response);
    if (!response.ok) throw new Error(`MCP HTTP ${response.status}: ${body.slice(0, 500)}`);
    const parsed = body.trim() ? parseRPC(body) : {};
    if (parsed.error) throw new Error(`MCP ${parsed.error.code ?? "error"}: ${parsed.error.message ?? "Request rejected"}`);
    return { result: parsed.result ?? {}, sessionId: response.headers.get("mcp-session-id") ?? sessionId };
  } finally {
    cleanup();
  }
}

async function initializeSession(row: ConnectorRow, signal?: AbortSignal) {
  const initialized = await rpc(row, "initialize", {
    protocolVersion: "2025-03-26",
    capabilities: {},
    clientInfo: { name: "Pocket Harness", version: "1.0.0" },
  }, 1, undefined, signal);
  await rpc(row, "notifications/initialized", {}, null, initialized.sessionId, signal);
  return initialized;
}

export async function discoverConnector(row: ConnectorRow, signal?: AbortSignal) {
  const initialized = await initializeSession(row, signal);
  const listed = (await rpc(row, "tools/list", {}, 2, initialized.sessionId, signal)).result;
  const rawTools = Array.isArray(listed.tools) ? listed.tools : [];
  const tools = rawTools.slice(0, 80).map((raw) => {
    const tool = raw as Record<string, unknown>;
    const annotations = tool.annotations && typeof tool.annotations === "object" ? tool.annotations as Record<string, unknown> : {};
    return {
      name: String(tool.name ?? "unnamed_tool").replace(/[^a-zA-Z0-9_-]/g, "_").slice(0, 80),
      description: String(tool.description ?? "Remote tool discovered through MCP").slice(0, 1000),
      inputSchema: (tool.inputSchema && typeof tool.inputSchema === "object" ? tool.inputSchema : { type: "object", properties: {} }) as Record<string, unknown>,
      readOnly: annotations.readOnlyHint === true,
    };
  });
  return { tools, serverInfo: initialized.result.serverInfo ?? null };
}

function providerName(row: ConnectorRow, toolName: string) {
  return `mcp_${row.id.replaceAll("-", "").slice(0, 10)}_${toolName}`.replace(/[^a-zA-Z0-9_-]/g, "_").slice(0, 120);
}

async function registry() {
  const rows = await db.select().from(connectors).where(and(eq(connectors.enabled, true), eq(connectors.status, "connected"))).orderBy(asc(connectors.createdAt));
  return rows.flatMap((row) => connectorDTO(row).tools.map((tool) => ({ row, tool, providerName: providerName(row, tool.name) })));
}

export async function connectorProviderTools(): Promise<ProviderTool[]> {
  return (await registry()).map(({ tool, providerName: name }) => ({
    name,
    description: `[Remote MCP; ${tool.readOnly ? "read-only" : "approval required"}] ${tool.description}`,
    inputSchema: tool.inputSchema,
  }));
}

export async function connectorToolInfo(name: string) {
  return (await registry()).find((item) => item.providerName === name) ?? null;
}

export async function executeConnectorTool(name: string, input: Record<string, unknown>, signal?: AbortSignal) {
  const match = await connectorToolInfo(name);
  if (!match) throw new Error("The remote connector or tool is no longer enabled. Rediscover it and retry.");
  const initialized = await initializeSession(match.row, signal);
  const result = (await rpc(match.row, "tools/call", { name: match.tool.name, arguments: input }, Date.now(), initialized.sessionId, signal)).result;
  if (result.isError === true) {
    const content = Array.isArray(result.content) ? result.content : [];
    throw new Error(content.map((item) => String((item as Record<string, unknown>).text ?? "")).join("\n") || "Remote MCP tool returned an error.");
  }
  if (Array.isArray(result.content)) {
    return result.content.map((item) => {
      const block = item as Record<string, unknown>;
      return block.type === "text" ? String(block.text ?? "") : JSON.stringify(block);
    }).join("\n").slice(0, 80_000) || "Remote tool completed without content.";
  }
  return JSON.stringify(result).slice(0, 80_000);
}
