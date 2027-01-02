import { describe, expect, it, vi } from "vitest";
import { DEFAULT_APP_PREFERENCES, sanitizePreferences } from "@/lib/app-preferences";

// Only pure helpers are exercised here; keep the DB module out of the unit run.
vi.mock("@/db", () => ({ db: {} }));

import { defaultMediaPath, generatedImageName, MEDIA_MUTATING_TOOL_NAMES, MEDIA_READ_TOOLS, parseImageGenerationResponse, parseVideoTask, sniffGeneratedImageMime } from "@/lib/media-tools";
import { createPdfBytes, extractPdfText } from "@/lib/pdf";

describe("generated PDFs", () => {
  it("creates a minimal PDF whose text extracts back", async () => {
    const bytes = createPdfBytes("Pocket Code", "Hello from the generated PDF tool.\nSecond line here.");
    expect(bytes.subarray(0, 5).toString()).toBe("%PDF-");
    const result = await extractPdfText(bytes);
    expect(result.pages).toBe(1);
    expect(result.text).toContain("Pocket Code");
    expect(result.text).toContain("Hello from the generated PDF tool.");
    expect(result.text).toContain("Second line here.");
  });

  it("paginates long content", async () => {
    const long = Array.from({ length: 300 }, (_, index) => `Line ${index} of the long document.`).join("\n");
    const bytes = createPdfBytes("Long", long);
    const result = await extractPdfText(bytes, 20, 200_000);
    expect(result.pages).toBeGreaterThan(1);
    expect(result.text).toContain("Line 299 of the long document.");
  });
});

describe("media tool destination paths", () => {
  it("slugifies generated image paths", () => {
    expect(defaultMediaPath("generate_image", { prompt: "A red fox in snow!" })).toBe("assets/generated-a-red-fox-in-snow.png");
  });

  it("slugifies PDF paths and honors explicit paths", () => {
    expect(defaultMediaPath("create_pdf", { title: "Quarterly Report 2027" })).toBe("docs/quarterly-report-2027.pdf");
    expect(defaultMediaPath("create_pdf", { path: "reports/final.pdf", title: "Ignored" })).toBe("reports/final.pdf");
  });

  it("registers both mutating media tools", () => {
    expect([...MEDIA_MUTATING_TOOL_NAMES].sort()).toEqual(["create_pdf", "generate_image", "generate_video"]);
  });
});

describe("new capability preferences", () => {
  it("defaults Exa and image tools off and PDF tools on", () => {
    expect(DEFAULT_APP_PREFERENCES.exaSearch).toBe(false);
    expect(DEFAULT_APP_PREFERENCES.imageTools).toBe(false);
    expect(DEFAULT_APP_PREFERENCES.pdfTools).toBe(true);
    expect(DEFAULT_APP_PREFERENCES.exaApiKey).toBe("");
  });

  it("trims a valid Exa API key and rejects keys with whitespace", () => {
    expect(sanitizePreferences({ exaApiKey: "  abc123  " }, DEFAULT_APP_PREFERENCES).exaApiKey).toBe("abc123");
    expect(sanitizePreferences({ exaApiKey: "has space" }, DEFAULT_APP_PREFERENCES).exaApiKey).toBe("");
  });

  it("round-trips the new boolean toggles", () => {
    const next = sanitizePreferences({ exaSearch: true, imageTools: true, pdfTools: false }, DEFAULT_APP_PREFERENCES);
    expect(next.exaSearch).toBe(true);
    expect(next.imageTools).toBe(true);
    expect(next.pdfTools).toBe(false);
  });
});

describe("image generation responses", () => {
  it("prefers base64 payloads and falls back to URLs", () => {
    expect(parseImageGenerationResponse({ data: [{ b64_json: "QUJD", url: "https://x/y.png" }] })).toEqual({ b64_json: "QUJD" });
    expect(parseImageGenerationResponse({ data: [{ url: "https://x/y.png" }] })).toEqual({ url: "https://x/y.png" });
  });

  it("rejects responses without image data", () => {
    expect(() => parseImageGenerationResponse({ data: [] })).toThrow("no image data");
    expect(() => parseImageGenerationResponse(null)).toThrow("no image data");
    expect(() => parseImageGenerationResponse({ data: [{}] })).toThrow("no image data");
  });

  it("sniffs common image signatures and defaults to PNG", () => {
    expect(sniffGeneratedImageMime(new Uint8Array([0x89, 0x50, 0x4e, 0x47]))).toBe("image/png");
    expect(sniffGeneratedImageMime(new Uint8Array([0xff, 0xd8, 0xff]))).toBe("image/jpeg");
    expect(sniffGeneratedImageMime(new Uint8Array([0x47, 0x49, 0x46, 0x38, 0x39, 0x61]))).toBe("image/gif");
    expect(sniffGeneratedImageMime(new Uint8Array([0x52, 0x49, 0x46, 0x46, 0, 0, 0, 0, 0x57, 0x45, 0x42, 0x50]))).toBe("image/webp");
    expect(sniffGeneratedImageMime(new Uint8Array([1, 2, 3]))).toBe("image/png");
  });

  it("builds slugified attachment names with the right extension", () => {
    expect(generatedImageName("A red fox in snow!", "image/png")).toBe("generated-a-red-fox-in-snow.png");
    expect(generatedImageName("***", "image/jpeg")).toBe("generated-image.jpg");
    expect(generatedImageName("cat", "image/webp")).toBe("generated-cat.webp");
  });
});

describe("video generation paths and tasks", () => {
  it("slugifies generated video paths", () => {
    expect(defaultMediaPath("generate_video", { prompt: "A car in neon rain" })).toBe("assets/generated-a-car-in-neon-rain.mp4");
  });

  it("normalizes create and poll task payloads", () => {
    expect(parseVideoTask({ id: "task_1", video_id: "vid_1", status: "processing" })).toEqual({
      id: "task_1", videoId: "vid_1", status: "processing", url: null, error: null,
    });
    expect(parseVideoTask({ status: "completed", url: "https://x/v.mp4" }).url).toBe("https://x/v.mp4");
    expect(parseVideoTask({ status: "failed", error: { message: "boom" } }).error).toBe("boom");
    expect(parseVideoTask(null).status).toBeNull();
  });
});

describe("agent model verification tool", () => {
  it("registers list_media_models as a read tool the agent can call itself", () => {
    expect(MEDIA_READ_TOOLS.map((tool) => tool.name)).toContain("list_media_models");
  });
});
