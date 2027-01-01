import { describe, expect, it, vi } from "vitest";
import { DEFAULT_APP_PREFERENCES, sanitizePreferences } from "@/lib/app-preferences";

// Only pure helpers are exercised here; keep the DB module out of the unit run.
vi.mock("@/db", () => ({ db: {} }));

import { defaultMediaPath, MEDIA_MUTATING_TOOL_NAMES } from "@/lib/media-tools";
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
    expect([...MEDIA_MUTATING_TOOL_NAMES].sort()).toEqual(["create_pdf", "generate_image"]);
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
