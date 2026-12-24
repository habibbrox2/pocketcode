import { afterEach, describe, expect, it, vi } from "vitest";
import { callProvider, testProvider, type ProviderConnection } from "@/lib/provider";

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
