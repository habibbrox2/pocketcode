import { afterEach, describe, expect, it, vi } from "vitest";
import { fetchProviderModels, modelListUrl } from "@/lib/provider-models";

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("modelListUrl", () => {
  it("builds OpenAI-compatible and Anthropic model endpoints", () => {
    expect(modelListUrl("openai", "https://api.openai.com")).toBe("https://api.openai.com/v1/models");
    expect(modelListUrl("openai", "https://api.deepseek.com/v1/")).toBe("https://api.deepseek.com/v1/models");
    expect(modelListUrl("anthropic", "https://api.anthropic.com/v1")).toBe("https://api.anthropic.com/v1/models");
  });
});

describe("fetchProviderModels", () => {
  it("returns sorted unique OpenAI-compatible model ids", async () => {
    const fetchMock = vi.fn(async () => Response.json({
      data: [{ id: "gpt-b" }, { id: "gpt-a" }, { id: "gpt-a" }],
    }));
    vi.stubGlobal("fetch", fetchMock);

    await expect(fetchProviderModels({
      protocol: "openai",
      baseUrl: "https://api.openai.com",
      apiKey: "sk-test",
    })).resolves.toEqual(["gpt-a", "gpt-b"]);

    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe("https://api.openai.com/v1/models");
    expect((init.headers as Record<string, string>).authorization).toBe("Bearer sk-test");
  });

  it("supports Anthropic model listing with display names", async () => {
    const fetchMock = vi.fn(async () => Response.json({
      data: [{ id: "claude-sonnet-4-5", display_name: "Claude Sonnet 4.5" }],
    }));
    vi.stubGlobal("fetch", fetchMock);
    await expect(fetchProviderModels({
      protocol: "anthropic",
      baseUrl: "https://api.anthropic.com",
      apiKey: "sk-ant-test",
    })).resolves.toEqual(["claude-sonnet-4-5"]);
    const [, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect((init.headers as Record<string, string>)["anthropic-version"]).toBe("2023-06-01");
    expect((init.headers as Record<string, string>)["x-api-key"]).toBe("sk-ant-test");
  });

  it("reports provider HTTP errors", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => Response.json({ error: { message: "bad key" } }, { status: 401 })));
    await expect(fetchProviderModels({
      protocol: "openai",
      baseUrl: "https://api.openai.com",
      apiKey: "bad",
    })).rejects.toThrow(/bad key|401/);
  });
});
