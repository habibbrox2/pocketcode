import { afterEach, describe, expect, it, vi } from "vitest";
import { callProvider, modeParams, testProvider, type ProviderConnection } from "@/lib/provider";

const connection: ProviderConnection = {
  protocol: "openai",
  baseUrl: "https://api.subq.example/v1",
  model: "subq-savant-1.4",
  apiKey: "test-key",
  maxTokens: 512,
  temperature: 0.2,
};

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("callProvider temperature fallback", () => {
  it("retries OpenAI-compatible requests without temperature when the model requires 1", async () => {
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(Response.json(
        { error: { message: "Unsupported value: 'temperature' must be 1." } },
        { status: 400 },
      ))
      .mockResolvedValueOnce(Response.json({
        choices: [{ message: { role: "assistant", content: "ok" } }],
        usage: { prompt_tokens: 2, completion_tokens: 1 },
      }));
    vi.stubGlobal("fetch", fetchMock);

    const reply = await callProvider(connection, {
      system: "system prompt",
      messages: [{ role: "user", content: "Hi" }],
      retries: 0,
    });

    expect(reply.text).toBe("ok");
    expect(fetchMock).toHaveBeenCalledTimes(2);
    const firstBody = JSON.parse((fetchMock.mock.calls[0][1] as RequestInit).body as string) as Record<string, unknown>;
    const secondBody = JSON.parse((fetchMock.mock.calls[1][1] as RequestInit).body as string) as Record<string, unknown>;
    expect(firstBody.temperature).toBe(0.2);
    expect(secondBody).not.toHaveProperty("temperature");
  });

  it("retries Anthropic Messages requests without temperature", async () => {
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(Response.json(
        { error: { message: "Unsupported value: 'temperature' must be 1." } },
        { status: 400 },
      ))
      .mockResolvedValueOnce(Response.json({
        content: [{ type: "text", text: "anthropic ok" }],
        usage: { input_tokens: 3, output_tokens: 2 },
      }));
    vi.stubGlobal("fetch", fetchMock);

    const reply = await callProvider({ ...connection, protocol: "anthropic", baseUrl: "https://api.anthropic.com" }, {
      system: "system prompt",
      messages: [{ role: "user", content: "Hi" }],
      retries: 0,
    });

    expect(reply.text).toBe("anthropic ok");
    expect(fetchMock).toHaveBeenCalledTimes(2);
    const secondBody = JSON.parse((fetchMock.mock.calls[1][1] as RequestInit).body as string) as Record<string, unknown>;
    expect(secondBody).not.toHaveProperty("temperature");
  });

  it("handles temperature-restricted models during connection tests", async () => {
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(Response.json(
        { error: { message: "Unsupported value: 'temperature' must be 1." } },
        { status: 400 },
      ))
      .mockResolvedValueOnce(Response.json({
        choices: [{ message: { role: "assistant", content: "CONNECTION_OK" } }],
      }));
    vi.stubGlobal("fetch", fetchMock);

    await expect(testProvider(connection)).resolves.toMatchObject({ reply: "CONNECTION_OK" });
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("sends Anthropic thinking without temperature in reasoning mode", async () => {
    const fetchMock = vi.fn().mockResolvedValueOnce(Response.json({
      content: [{ type: "text", text: "reasoning ok" }],
      usage: { input_tokens: 3, output_tokens: 2 },
    }));
    vi.stubGlobal("fetch", fetchMock);

    const reply = await callProvider(
      { ...connection, protocol: "anthropic", baseUrl: "https://api.anthropic.com", maxTokens: 4096 },
      {
        system: "system prompt",
        messages: [{ role: "user", content: "Hi" }],
        maxTokens: 4096,
        mode: "reasoning",
        retries: 0,
      },
    );

    expect(reply.text).toBe("reasoning ok");
    const body = JSON.parse((fetchMock.mock.calls[0][1] as RequestInit).body as string) as Record<string, unknown>;
    expect(body.thinking).toEqual({ type: "enabled", budget_tokens: 2048 });
    expect(body).not.toHaveProperty("temperature");
  });

  it("omits Anthropic thinking when maxTokens is below 2048 in reasoning mode", async () => {
    const fetchMock = vi.fn().mockResolvedValueOnce(Response.json({
      content: [{ type: "text", text: "small ok" }],
      usage: { input_tokens: 3, output_tokens: 2 },
    }));
    vi.stubGlobal("fetch", fetchMock);

    await callProvider(
      { ...connection, protocol: "anthropic", baseUrl: "https://api.anthropic.com", maxTokens: 1024 },
      {
        system: "system prompt",
        messages: [{ role: "user", content: "Hi" }],
        maxTokens: 1024,
        mode: "reasoning",
        retries: 0,
      },
    );

    const body = JSON.parse((fetchMock.mock.calls[0][1] as RequestInit).body as string) as Record<string, unknown>;
    expect(body).not.toHaveProperty("thinking");
    expect(body.temperature).toBe(0.2);
  });

  it("sends reasoning_effort for OpenAI-compatible reasoning mode", async () => {
    const fetchMock = vi.fn().mockResolvedValueOnce(Response.json({
      choices: [{ message: { role: "assistant", content: "reasoning ok" } }],
      usage: { prompt_tokens: 2, completion_tokens: 1 },
    }));
    vi.stubGlobal("fetch", fetchMock);

    const reply = await callProvider(connection, {
      system: "system prompt",
      messages: [{ role: "user", content: "Hi" }],
      mode: "reasoning",
      retries: 0,
    });

    expect(reply.text).toBe("reasoning ok");
    const body = JSON.parse((fetchMock.mock.calls[0][1] as RequestInit).body as string) as Record<string, unknown>;
    expect(body.reasoning_effort).toBe("high");
  });

  it("sends neither thinking nor reasoning_effort in fast mode", async () => {
    const openAiFetch = vi.fn().mockResolvedValueOnce(Response.json({
      choices: [{ message: { role: "assistant", content: "fast ok" } }],
      usage: { prompt_tokens: 2, completion_tokens: 1 },
    }));
    vi.stubGlobal("fetch", openAiFetch);
    await callProvider(connection, {
      system: "system prompt",
      messages: [{ role: "user", content: "Hi" }],
      mode: "fast",
      retries: 0,
    });
    const openAiBody = JSON.parse((openAiFetch.mock.calls[0][1] as RequestInit).body as string) as Record<string, unknown>;
    expect(openAiBody).not.toHaveProperty("reasoning_effort");
    expect(openAiBody).not.toHaveProperty("thinking");
    expect(openAiBody.temperature).toBe(0.2);

    const anthropicFetch = vi.fn().mockResolvedValueOnce(Response.json({
      content: [{ type: "text", text: "fast ok" }],
      usage: { input_tokens: 3, output_tokens: 2 },
    }));
    vi.stubGlobal("fetch", anthropicFetch);
    await callProvider({ ...connection, protocol: "anthropic", baseUrl: "https://api.anthropic.com" }, {
      system: "system prompt",
      messages: [{ role: "user", content: "Hi" }],
      mode: "fast",
      retries: 0,
    });
    const anthropicBody = JSON.parse((anthropicFetch.mock.calls[0][1] as RequestInit).body as string) as Record<string, unknown>;
    expect(anthropicBody).not.toHaveProperty("thinking");
    expect(anthropicBody.temperature).toBe(0.2);
  });

  it("retries OpenAI reasoning requests without reasoning_effort after a 400", async () => {
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(Response.json(
        { error: { message: "Unsupported parameter: 'reasoning_effort' is not supported for this model." } },
        { status: 400 },
      ))
      .mockResolvedValueOnce(Response.json({
        choices: [{ message: { role: "assistant", content: "fallback ok" } }],
        usage: { prompt_tokens: 2, completion_tokens: 1 },
      }));
    vi.stubGlobal("fetch", fetchMock);

    const reply = await callProvider(connection, {
      system: "system prompt",
      messages: [{ role: "user", content: "Hi" }],
      mode: "reasoning",
      retries: 0,
    });

    expect(reply.text).toBe("fallback ok");
    expect(fetchMock).toHaveBeenCalledTimes(2);
    const firstBody = JSON.parse((fetchMock.mock.calls[0][1] as RequestInit).body as string) as Record<string, unknown>;
    const secondBody = JSON.parse((fetchMock.mock.calls[1][1] as RequestInit).body as string) as Record<string, unknown>;
    expect(firstBody.reasoning_effort).toBe("high");
    expect(secondBody).not.toHaveProperty("reasoning_effort");
  });

  it("retries Anthropic reasoning requests without thinking after a 400", async () => {
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(Response.json(
        { error: { message: "'thinking' is not supported for this model." } },
        { status: 400 },
      ))
      .mockResolvedValueOnce(Response.json({
        content: [{ type: "text", text: "fallback ok" }],
        usage: { input_tokens: 3, output_tokens: 2 },
      }));
    vi.stubGlobal("fetch", fetchMock);

    const reply = await callProvider(
      { ...connection, protocol: "anthropic", baseUrl: "https://api.anthropic.com", maxTokens: 4096 },
      {
        system: "system prompt",
        messages: [{ role: "user", content: "Hi" }],
        maxTokens: 4096,
        mode: "reasoning",
        retries: 0,
      },
    );

    expect(reply.text).toBe("fallback ok");
    expect(fetchMock).toHaveBeenCalledTimes(2);
    const firstBody = JSON.parse((fetchMock.mock.calls[0][1] as RequestInit).body as string) as Record<string, unknown>;
    const secondBody = JSON.parse((fetchMock.mock.calls[1][1] as RequestInit).body as string) as Record<string, unknown>;
    expect(firstBody.thinking).toEqual({ type: "enabled", budget_tokens: 2048 });
    expect(secondBody).not.toHaveProperty("thinking");
    expect(secondBody).not.toHaveProperty("temperature");
  });

  it("sends no mode params in fast mode", () => {
    expect(modeParams("openai", "fast", 512)).toEqual({});
    expect(modeParams("anthropic", "fast", 512)).toEqual({});
    expect(modeParams("openai", undefined, 512)).toEqual({});
  });

  it("sends reasoning params per protocol with a valid Anthropic budget", () => {
    expect(modeParams("openai", "reasoning", 512)).toEqual({ reasoning_effort: "high" });
    expect(modeParams("anthropic", "reasoning", 512)).toEqual({});
    const anthropic = modeParams("anthropic", "reasoning", 4096) as { thinking: { type: string; budget_tokens: number } };
    expect(anthropic.thinking.type).toBe("enabled");
    expect(anthropic.thinking.budget_tokens).toBe(2048);
  });

  it("includes reasoning params in reasoning mode requests", async () => {
    const fetchMock = vi.fn(async () => Response.json({
      choices: [{ message: { role: "assistant", content: "deep" } }],
    }));
    vi.stubGlobal("fetch", fetchMock);
    await callProvider(connection, { system: "s", messages: [{ role: "user", content: "Hi" }], retries: 0, mode: "reasoning" });
    const body = JSON.parse((fetchMock.mock.calls[0][1] as RequestInit).body as string) as Record<string, unknown>;
    expect(body.reasoning_effort).toBe("high");
  });

  it("retries without mode params when the endpoint rejects them", async () => {
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(Response.json(
        { error: { message: "Unsupported parameter: reasoning_effort is not supported" } },
        { status: 400 },
      ))
      .mockResolvedValueOnce(Response.json({
        choices: [{ message: { role: "assistant", content: "ok" } }],
      }));
    vi.stubGlobal("fetch", fetchMock);
    const reply = await callProvider(connection, { system: "s", messages: [{ role: "user", content: "Hi" }], retries: 0, mode: "reasoning" });
    expect(reply.text).toBe("ok");
    const secondBody = JSON.parse((fetchMock.mock.calls[1][1] as RequestInit).body as string) as Record<string, unknown>;
    expect(secondBody).not.toHaveProperty("reasoning_effort");
    expect(secondBody.temperature).toBe(0.2);
  });

  it("does not retry unrelated validation failures", async () => {
    const fetchMock = vi.fn(async () => Response.json(
      { error: { message: "Model not found" } },
      { status: 400 },
    ));
    vi.stubGlobal("fetch", fetchMock);

    await expect(callProvider(connection, {
      system: "system prompt",
      messages: [{ role: "user", content: "Hi" }],
      retries: 0,
    })).rejects.toThrow(/400.*Model not found/);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
});
