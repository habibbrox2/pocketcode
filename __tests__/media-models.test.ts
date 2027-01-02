import { describe, expect, it } from "vitest";
import {
  isImageGenerationModel,
  isVideoGenerationModel,
  isVisionModel,
  knownModelsForProvider,
  pickMediaModel,
  resolveMediaConnection,
  type MediaProviderCandidate,
} from "@/lib/media-models";

const candidate = (overrides: Partial<MediaProviderCandidate>): MediaProviderCandidate => ({
  id: "p1",
  name: "Provider",
  protocol: "openai",
  baseUrl: "https://api.example.com/v1",
  model: "gpt-4.1-mini",
  apiKey: "key",
  ...overrides,
});

describe("media model classification", () => {
  it("recognizes image generation models and rejects vision-language ones", () => {
    expect(isImageGenerationModel("agnes-image-2.5-flash")).toBe(true);
    expect(isImageGenerationModel("gpt-image-1")).toBe(true);
    expect(isImageGenerationModel("dall-e-3")).toBe(true);
    expect(isImageGenerationModel("qwen2.5-vl-7b")).toBe(false);
    expect(isImageGenerationModel("gpt-4.1-mini")).toBe(false);
  });

  it("recognizes video and vision models", () => {
    expect(isVideoGenerationModel("agnes-video-2.5-flash")).toBe(true);
    expect(isVideoGenerationModel("sora-2")).toBe(true);
    expect(isVideoGenerationModel("agnes-image-2.5-flash")).toBe(false);
    expect(isVisionModel("gpt-4o-mini")).toBe(true);
    expect(isVisionModel("claude-sonnet-4-5")).toBe(true);
    expect(isVisionModel("qwen2.5-vl-7b")).toBe(true);
    expect(isVisionModel("deepseek-chat")).toBe(false);
    expect(isVisionModel("llama-3.3-70b-versatile")).toBe(false);
  });
});

describe("pickMediaModel", () => {
  it("prefers the highest-versioned matching model", () => {
    expect(pickMediaModel(["agnes-image-2.0-flash", "agnes-image-2.5-flash", "gpt-4.1-mini"], "image")).toBe("agnes-image-2.5-flash");
  });

  it("honors an explicit matching model even when unlisted", () => {
    expect(pickMediaModel(["gpt-4.1-mini"], "image", "agnes-image-2.1-flash")).toBe("agnes-image-2.1-flash");
    expect(pickMediaModel(["agnes-image-2.5-flash"], "image", "gpt-4.1-mini")).toBe("agnes-image-2.5-flash");
  });

  it("returns null when nothing matches", () => {
    expect(pickMediaModel(["gpt-4.1-mini", "deepseek-chat"], "video")).toBeNull();
  });
});

describe("known models", () => {
  it("gives Agnes hosts image/video models without a catalog fetch", () => {
    expect(knownModelsForProvider("image", "https://apihub.agnes-ai.com/v1")[0]).toBe("agnes-image-2.5-flash");
    expect(knownModelsForProvider("video", "https://apihub.agnes-ai.com/v1")[0]).toBe("agnes-video-2.5-flash");
    expect(knownModelsForProvider("image", "https://api.openai.com/v1")).toEqual([]);
  });
});

describe("resolveMediaConnection", () => {
  it("switches to an Agnes provider's image model when the session provider is Anthropic", async () => {
    const anthropic = candidate({ id: "a", protocol: "anthropic", baseUrl: "https://api.anthropic.com", model: "claude-sonnet-4-5" });
    const agnes = candidate({ id: "g", name: "Agnes AI", baseUrl: "https://apihub.agnes-ai.com/v1", model: "agnes-2.0-flash" });
    const resolved = await resolveMediaConnection({
      kind: "image",
      providers: [anthropic, agnes],
      fetchModels: async () => { throw new Error("must not be called for Agnes known models"); },
    });
    expect(resolved?.providerId).toBe("g");
    expect(resolved?.model).toBe("agnes-image-2.5-flash");
    expect(resolved?.switched).toBe(true);
  });

  it("discovers an image model from the provider catalog", async () => {
    const openai = candidate({ model: "gpt-4.1-mini" });
    const resolved = await resolveMediaConnection({
      kind: "image",
      providers: [openai],
      fetchModels: async () => ["gpt-4.1-mini", "gpt-image-1", "dall-e-3"],
    });
    expect(resolved?.model).toBe("gpt-image-1");
  });

  it("keeps a vision-capable session model without switching", async () => {
    const vision = candidate({ protocol: "anthropic", baseUrl: "https://api.anthropic.com", model: "claude-sonnet-4-5" });
    const resolved = await resolveMediaConnection({
      kind: "vision",
      providers: [vision],
      fetchModels: async () => [],
    });
    expect(resolved?.model).toBe("claude-sonnet-4-5");
    expect(resolved?.switched).toBe(false);
  });

  it("returns null when no provider can serve the kind", async () => {
    const textOnly = candidate({ model: "deepseek-chat", baseUrl: "https://api.deepseek.com/v1" });
    const resolved = await resolveMediaConnection({
      kind: "video",
      providers: [textOnly],
      fetchModels: async () => ["deepseek-chat"],
    });
    expect(resolved).toBeNull();
  });
});
