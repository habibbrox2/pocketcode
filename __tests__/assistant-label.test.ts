import { describe, expect, it } from "vitest";
import { assistantLabel } from "@/lib/assistant-label";

describe("assistantLabel", () => {
  it("labels Anthropic endpoints as Claude", () => {
    expect(assistantLabel({ name: "Anthropic", protocol: "anthropic" })).toBe("Claude");
  });

  it("uses the provider name for OpenAI-compatible endpoints", () => {
    expect(assistantLabel({ name: "AnyWhereFree", protocol: "openai" })).toBe("AnyWhereFree");
  });

  it("falls back to a neutral label when the provider is missing or unnamed", () => {
    expect(assistantLabel(null)).toBe("Assistant");
    expect(assistantLabel(undefined)).toBe("Assistant");
    expect(assistantLabel({ name: "   ", protocol: "openai" })).toBe("Assistant");
  });
});
