import type { ProviderProtocol } from "./types";

export type ToolCall = {
  id: string;
  name: string;
  input: Record<string, unknown>;
};

export type ProviderConnection = {
  protocol: ProviderProtocol;
  baseUrl: string;
  model: string;
  apiKey: string;
  maxTokens: number;
  temperature: number;
};

export type ProviderReply = {
  rawMessage: Record<string, unknown>;
  text: string;
  calls: ToolCall[];
  inputTokens: number;
  outputTokens: number;
};

export type ProviderTool = {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
};

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

export function validateBaseUrl(value: string) {
  const url = new URL(value);
  if (!['http:', 'https:'].includes(url.protocol)) {
    throw new Error("Provider URL must use HTTP or HTTPS.");
  }
  return url.toString().replace(/\/$/, "");
}

export function endpointFor(connection: ProviderConnection, test = false) {
  const base = validateBaseUrl(connection.baseUrl).replace(/\/$/, "");
  const suffix = connection.protocol === "anthropic" ? "messages" : "chat/completions";
  if (base.endsWith(`/${suffix}`)) return base;
  return `${base}${base.endsWith("/v1") ? "" : "/v1"}/${suffix}`;
}

async function readError(response: Response) {
  const body = await response.text();
  let detail = body.slice(0, 700);
  try {
    const parsed = JSON.parse(body) as { error?: { message?: string } | string; message?: string };
    if (typeof parsed.error === "string") detail = parsed.error;
    else if (parsed.error?.message) detail = parsed.error.message;
    else if (parsed.message) detail = parsed.message;
  } catch {
    // Keep the plain-text provider response.
  }
  return `${response.status} ${response.statusText}: ${detail || "No error detail returned"}`;
}

async function request(connection: ProviderConnection, init: RequestInit, retries = 1) {
  let lastError = "";
  for (let attempt = 0; attempt <= retries; attempt += 1) {
    try {
      const response = await fetch(endpointFor(connection), {
        ...init,
        signal: AbortSignal.timeout(60_000),
        cache: "no-store",
      });
      if (response.ok) return response;
      lastError = await readError(response);
      const retryable = response.status === 429 || response.status >= 500;
      if (!retryable || attempt === retries) throw new Error(lastError);
    } catch (error) {
      lastError = error instanceof Error ? error.message : "Provider request failed";
      if (attempt === retries || /^(4\d\d)/.test(lastError)) throw new Error(lastError);
    }
    await sleep(600 * (attempt + 1));
  }
  throw new Error(lastError || "Provider request failed");
}

function headers(connection: ProviderConnection) {
  const result: Record<string, string> = { "content-type": "application/json" };
  if (connection.apiKey) {
    result.authorization = `Bearer ${connection.apiKey}`;
    if (connection.protocol === "anthropic") result["x-api-key"] = connection.apiKey;
  }
  if (connection.protocol === "anthropic") result["anthropic-version"] = "2023-06-01";
  return result;
}

function rejectsTemperature(message: string) {
  return /(^|\s)400(\s|:|$)/.test(message)
    && /temperature/i.test(message)
    && /(unsupported|must be|not supported|invalid|only)/i.test(message);
}

async function requestWithTemperatureFallback(
  connection: ProviderConnection,
  buildBody: (includeTemperature: boolean) => Record<string, unknown>,
  retries: number,
) {
  const send = (body: Record<string, unknown>) => request(connection, {
    method: "POST",
    headers: headers(connection),
    body: JSON.stringify(body),
  }, retries);
  try {
    return await send(buildBody(true));
  } catch (error) {
    const message = error instanceof Error ? error.message : "";
    if (!rejectsTemperature(message)) throw error;
    return send(buildBody(false));
  }
}

function parseArguments(value: unknown): Record<string, unknown> {
  if (typeof value !== "string") return {};
  try {
    const parsed = JSON.parse(value) as unknown;
    return parsed && typeof parsed === "object" && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : {};
  } catch {
    return { _invalidArguments: value };
  }
}

export async function callProvider(
  connection: ProviderConnection,
  options: {
    system: string;
    messages: Record<string, unknown>[];
    tools?: ProviderTool[];
    maxTokens?: number;
    retries?: number;
  },
): Promise<ProviderReply> {
  const maxTokens = options.maxTokens ?? connection.maxTokens;
  const common = (includeTemperature: boolean) => ({
    model: connection.model,
    max_tokens: maxTokens,
    ...(includeTemperature ? { temperature: connection.temperature } : {}),
  });

  if (connection.protocol === "anthropic") {
    const response = await requestWithTemperatureFallback(connection, (includeTemperature) => ({
      ...common(includeTemperature),
      system: options.system,
      messages: options.messages,
      tools: options.tools?.map((tool) => ({
        name: tool.name,
        description: tool.description,
        input_schema: tool.inputSchema,
      })),
    }), options.retries ?? 1);
    const data = (await response.json()) as {
      content?: Array<Record<string, unknown>>;
      usage?: { input_tokens?: number; output_tokens?: number };
    };
    const blocks = data.content ?? [];
    const text = blocks
      .filter((block) => block.type === "text")
      .map((block) => String(block.text ?? ""))
      .join("\n");
    const calls = blocks
      .filter((block) => block.type === "tool_use")
      .map((block) => ({
        id: String(block.id ?? crypto.randomUUID()),
        name: String(block.name ?? ""),
        input: (block.input && typeof block.input === "object"
          ? block.input
          : {}) as Record<string, unknown>,
      }));
    return {
      rawMessage: { role: "assistant", content: blocks },
      text,
      calls,
      inputTokens: data.usage?.input_tokens ?? 0,
      outputTokens: data.usage?.output_tokens ?? 0,
    };
  }

  const response = await requestWithTemperatureFallback(connection, (includeTemperature) => ({
    ...common(includeTemperature),
    messages: [{ role: "system", content: options.system }, ...options.messages],
    tools: options.tools?.map((tool) => ({
      type: "function",
      function: {
        name: tool.name,
        description: tool.description,
        parameters: tool.inputSchema,
      },
    })),
    tool_choice: options.tools?.length ? "auto" : undefined,
  }), options.retries ?? 1);
  const data = (await response.json()) as {
    choices?: Array<{ message?: Record<string, unknown> }>;
    usage?: { prompt_tokens?: number; completion_tokens?: number };
  };
  const message = data.choices?.[0]?.message;
  if (!message) throw new Error("Provider returned no assistant message.");
  const rawCalls = Array.isArray(message.tool_calls) ? message.tool_calls : [];
  const calls = rawCalls.map((raw, index) => {
    const call = raw as {
      id?: string;
      function?: { name?: string; arguments?: unknown };
    };
    return {
      id: String(call.id ?? `call_${Date.now()}_${index}`),
      name: String(call.function?.name ?? ""),
      input: parseArguments(call.function?.arguments),
    };
  });
  return {
    rawMessage: message,
    text: typeof message.content === "string" ? message.content : "",
    calls,
    inputTokens: data.usage?.prompt_tokens ?? 0,
    outputTokens: data.usage?.completion_tokens ?? 0,
  };
}

export async function testProvider(connection: ProviderConnection) {
  const started = Date.now();
  const reply = await callProvider(
    { ...connection, maxTokens: 32, temperature: 0 },
    {
      system: "You are a connectivity check. Reply with exactly: CONNECTION_OK",
      messages: [{ role: "user", content: "Check this connection." }],
      maxTokens: 32,
    },
  );
  return {
    latencyMs: Date.now() - started,
    reply: reply.text.trim().slice(0, 120) || "Connected (empty response)",
    inputTokens: reply.inputTokens,
    outputTokens: reply.outputTokens,
  };
}
