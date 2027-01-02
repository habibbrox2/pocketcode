import { describe, expect, it } from "vitest";
import {
  curatedModelsForProvider,
  isImageGenerationModel,
  isVideoGenerationModel,
  isVisionModel,
  knownModelsForProvider,
  pickMediaModel,
  resolveMediaConnection,
  summarizeProvidersMedia,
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
  });

  it("carries officially-current (Dec 2026) catalogs per host", () => {
    expect(curatedModelsForProvider("image", "https://api.openai.com/v1")[0]).toBe("gpt-image-2.6-sunburst");
    expect(curatedModelsForProvider("image", "https://generativelanguage.googleapis.com/v1beta/openai")).toContain("gemini-nano-banana-3");
    expect(curatedModelsForProvider("image", "https://api.x.ai/v1")).toEqual(["grok-imagine-image-2.0", "grok-imagine-image"]);
    expect(curatedModelsForProvider("video", "https://api.x.ai/v1")[0]).toBe("grok-imagine-video-1.5");
    // Sora shut down 2026-09-24: no OpenAI video catalog entry.
    expect(curatedModelsForProvider("video", "https://api.openai.com/v1")).toEqual([]);
    expect(curatedModelsForProvider("image", "https://api.example.com/v1")).toEqual([]);
    expect(curatedModelsForProvider("vision", "https://apihub.agnes-ai.com/v1")).toEqual([]);
  });
});

describe("scoring against retired families", () => {
  it("ranks current gpt-image above retired gpt-image-1 and dall-e-3", () => {
    expect(pickMediaModel(["gpt-image-1", "dall-e-3", "gpt-image-2.5-flare"], "image")).toBe("gpt-image-2.5-flare");
    expect(pickMediaModel(["dall-e-3", "gpt-image-1"], "image")).toBe("gpt-image-1");
  });

  it("ranks Nano Banana 3 above the legacy Gemini image model", () => {
    expect(pickMediaModel(["gemini-2.5-flash-image", "gemini-nano-banana-3"], "image")).toBe("gemini-nano-banana-3");
  });

  it("sinks shut-down Sora below current video models", () => {
    expect(pickMediaModel(["sora-2", "grok-imagine-video-1.5"], "video")).toBe("grok-imagine-video-1.5");
  });

  it("prefers stable releases over previews when versions tie", () => {
    expect(pickMediaModel(["agnes-image-2.5-flash-preview", "agnes-image-2.5-flash"], "image")).toBe("agnes-image-2.5-flash");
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

  it("uses the verified OpenAI catalog without fetching /models", async () => {
    const openai = candidate({ baseUrl: "https://api.openai.com/v1", model: "gpt-4.1-mini" });
    const resolved = await resolveMediaConnection({
      kind: "image",
      providers: [openai],
      fetchModels: async () => { throw new Error("must not be called when a curated catalog exists"); },
    });
    expect(resolved?.model).toBe("gpt-image-2.6-sunburst");
  });

  it("prefers a curated catalog hit over another provider's discovery", async () => {
    const custom = candidate({ id: "c", baseUrl: "https://api.example.com/v1", model: "gpt-4.1-mini" });
    const agnes = candidate({ id: "g", name: "Agnes AI", baseUrl: "https://apihub.agnes-ai.com/v1", model: "agnes-2.0-flash" });
    const resolved = await resolveMediaConnection({
      kind: "image",
      providers: [custom, agnes],
      fetchModels: async () => ["gpt-image-1"],
    });
    expect(resolved?.providerId).toBe("g");
    expect(resolved?.model).toBe("agnes-image-2.5-flash");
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

describe("summarizeProvidersMedia (agent verification report)", () => {
  const report = summarizeProvidersMedia({
    kind: "all",
    providers: [
      {
        name: "Anthropic", protocol: "anthropic", baseUrl: "https://api.anthropic.com",
        chatModel: "claude-sonnet-4-5", isSessionProvider: true,
        models: ["claude-sonnet-4-5", "claude-opus-4-5"], modelsSource: "live",
      },
      {
        name: "Agnes AI", protocol: "openai", baseUrl: "https://apihub.agnes-ai.com/v1",
        chatModel: "agnes-2.0-flash", isSessionProvider: false,
        models: ["agnes-2.0-flash", "agnes-image-2.0-flash", "agnes-image-2.5-flash", "agnes-video-2.5-flash"],
        modelsSource: "live",
      },
    ],
  });

  it("marks the session provider and classifies models per capability", () => {
    expect(report).toContain("Anthropic (anthropic, api.anthropic.com) — session provider");
    expect(report).toContain("Chat/text for writing files: claude-sonnet-4-5");
    expect(report).toContain("Vision (image analysis): claude-sonnet-4-5, claude-opus-4-5");
    expect(report).toContain("Image generation: none");
    expect(report).toContain("Agnes AI (openai, apihub.agnes-ai.com)");
    expect(report).toContain("Image generation: agnes-image-2.5-flash, agnes-image-2.0-flash");
    expect(report).toContain("Video generation: agnes-video-2.5-flash");
  });

  it("filters sections by kind and notes when the live catalog was unavailable", () => {
    const videoOnly = summarizeProvidersMedia({
      kind: "video",
      providers: [{
        name: "Custom", protocol: "openai", baseUrl: "https://api.example.com/v1",
        chatModel: "some-chat", isSessionProvider: false, models: [], modelsSource: "unavailable",
      }],
    });
    expect(videoOnly).toContain("Video generation: none");
    expect(videoOnly).not.toContain("Image generation:");
    expect(videoOnly).toContain("(live model list unavailable)");
  });
});
