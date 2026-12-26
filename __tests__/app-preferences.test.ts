import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { DEFAULT_APP_PREFERENCES, sanitizePreferences } from "@/lib/app-preferences";

describe("app preferences", () => {
  it("has no default tab preference", () => {
    expect("defaultTab" in DEFAULT_APP_PREFERENCES).toBe(false);
  });

  it("ignores legacy defaultTab values during sanitization", () => {
    const next = sanitizePreferences({ defaultTab: "files", haptics: false }, DEFAULT_APP_PREFERENCES);
    expect("defaultTab" in next).toBe(false);
    expect(next.haptics).toBe(false);
  });

  it("does not restore stored or default tabs on workspace startup", () => {
    const workspace = readFileSync("src/components/workspace.tsx", "utf8");
    expect(workspace).not.toMatch(/preferences\.tab|defaultTab|hasStoredTab/);
    const settings = readFileSync("src/components/settings-screens.tsx", "utf8");
    expect(settings).not.toContain("Default tab");
  });
});
