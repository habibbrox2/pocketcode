import { validateBaseUrl } from "./provider";
import { fetchOutbound, privateOutboundAllowed } from "./url-security";
import type { ProviderProtocol } from "./types";

export function modelListUrl(protocol: ProviderProtocol, baseUrl: string): string {
  let base = validateBaseUrl(baseUrl).replace(/\/$/, "");
  if (protocol === "anthropic") base = base.replace(/\/messages$/, "");
  else base = base.replace(/\/chat\/completions$/, "");
  const root = base.endsWith("/v1") ? base : `${base}/v1`;
  return `${root}/models`;
}

async function errorDetail(response: Response) {
  const text = await response.text();
  try {
    const parsed = JSON.parse(text) as { error?: { message?: string } | string; message?: string };
    if (typeof parsed.error === "string") return parsed.error;
    if (parsed.error?.message) return parsed.error.message;
    if (parsed.message) return parsed.message;
  } catch {
    // Keep the raw body preview below.
  }
  return text.slice(0, 300) || "No error detail returned";
}

export async function fetchProviderModels(input: {
  protocol: ProviderProtocol;
  baseUrl: string;
  apiKey?: string;
}): Promise<string[]> {
  const url = modelListUrl(input.protocol, input.baseUrl);
  const headers: Record<string, string> = { accept: "application/json" };
  if (input.apiKey) {
    headers.authorization = `Bearer ${input.apiKey}`;
    if (input.protocol === "anthropic") headers["x-api-key"] = input.apiKey;
  }
  if (input.protocol === "anthropic") headers["anthropic-version"] = "2023-06-01";

  let response: Response;
  try {
    response = await fetchOutbound(url, {
      headers,
      signal: AbortSignal.timeout(20_000),
      cache: "no-store",
    }, {
      allowPrivate: privateOutboundAllowed("provider"),
      label: "Provider URL",
    });
  } catch (error) {
    throw new Error(`Could not reach the provider model list: ${error instanceof Error ? error.message : "network error"}`);
  }
  if (!response.ok) {
    throw new Error(`Provider model list failed (${response.status}): ${await errorDetail(response)}`);
  }
  let data: unknown;
  try {
    data = await response.json();
  } catch {
    throw new Error("Provider returned an invalid JSON model list.");
  }
  const rows = Array.isArray(data)
    ? data
    : data && typeof data === "object" && Array.isArray((data as { data?: unknown }).data)
      ? (data as { data: unknown[] }).data
      : data && typeof data === "object" && Array.isArray((data as { models?: unknown }).models)
        ? (data as { models: unknown[] }).models
        : [];
  const ids = rows
    .map((row) => {
      if (typeof row === "string") return row;
      if (!row || typeof row !== "object") return "";
      const record = row as { id?: unknown; name?: unknown; model?: unknown };
      return String(record.id ?? record.model ?? record.name ?? "");
    })
    .map((id) => id.trim())
    .filter(Boolean);
  return Array.from(new Set(ids)).sort((a, b) => a.localeCompare(b));
}
