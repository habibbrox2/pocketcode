import { afterEach, describe, expect, it, vi } from "vitest";
import {
  EMPTY_SUGGESTION_USAGE,
  addClickUsage,
  addPromptUsage,
  loadSuggestionUsage,
  mergeSuggestionUsage,
  sanitizeSuggestionUsage,
  saveSuggestionUsage,
} from "@/lib/suggestion-usage";

function stubBrowserStorage() {
  const store = new Map<string, string>();
  vi.stubGlobal("window", {
    localStorage: {
      getItem: (key: string) => store.get(key) ?? null,
      setItem: (key: string, value: string) => store.set(key, value),
      removeItem: (key: string) => store.delete(key),
    },
  });
  return store;
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.resetModules();
});

describe("suggestion usage", () => {
  it("trims, caps at 8, and drops invalid or blank entries", () => {
    const prompts = Array.from({ length: 12 }, (_, index) => ({
      text: `  task ${index}  `,
      projectId: "p1",
      at: `2026-01-01T00:00:${String(index).padStart(2, "0")}.000Z`,
    }));
    const raw = { prompts: [{ text: "x".repeat(601), projectId: "p1", at: "t" }, ...prompts], clicks: [] };
    const clean = sanitizeSuggestionUsage(raw);
    expect(clean.prompts).toHaveLength(8);
    expect(clean.prompts[0].text).toBe("task 11");
    expect(clean.prompts.every((item) => item.text.length <= 600)).toBe(true);
  });

  it("prepends and dedupes prompts per project", () => {
    const first = addPromptUsage(EMPTY_SUGGESTION_USAGE, { text: " Review README ", projectId: "p1", at: "t1" });
    const second = addPromptUsage(first, { text: "Review README", projectId: "p1", at: "t2" });
    expect(second.prompts).toHaveLength(1);
    expect(second.prompts[0].at).toBe("t2");
    const otherProject = addPromptUsage(second, { text: "Review README", projectId: "p2", at: "t3" });
    expect(otherProject.prompts).toHaveLength(2);
  });

  it("ignores blank and over-600-character prompts", () => {
    expect(addPromptUsage(EMPTY_SUGGESTION_USAGE, { text: "   ", projectId: "p1", at: "t" }).prompts).toHaveLength(0);
    expect(addPromptUsage(EMPTY_SUGGESTION_USAGE, { text: "x".repeat(601), projectId: "p1", at: "t" }).prompts).toHaveLength(0);
  });

  it("prepends and dedupes clicked suggestions by project and prompt", () => {
    const first = addClickUsage(EMPTY_SUGGESTION_USAGE, { label: "Review", prompt: "Read a.ts", projectId: "p1", at: "t1" });
    const second = addClickUsage(first, { label: "Review", prompt: "Read a.ts", projectId: "p1", at: "t2" });
    expect(second.clicks).toHaveLength(1);
    expect(second.clicks[0].at).toBe("t2");
  });

  it("drops blank clicks, trims click fields, and caps clicks at 8", () => {
    let usage = EMPTY_SUGGESTION_USAGE;
    for (let index = 0; index < 12; index += 1) {
      usage = addClickUsage(usage, {
        label: `  Label ${index}  `,
        prompt: `  Prompt ${index}  `,
        projectId: "p1",
        at: `t${index}`,
      });
    }
    expect(usage.clicks).toHaveLength(8);
    expect(usage.clicks[0].label).toBe("Label 11");
    expect(usage.clicks[0].prompt).toBe("Prompt 11");
    expect(addClickUsage(usage, { label: " ", prompt: "Do work", projectId: "p1", at: "t" }).clicks).toHaveLength(8);
    expect(addClickUsage(usage, { label: "Label", prompt: "  ", projectId: "p1", at: "t" }).clicks).toHaveLength(8);
  });

  it("sanitizes invalid raw input and click entries", () => {
    expect(sanitizeSuggestionUsage(null)).toEqual({ prompts: [], clicks: [] });
    expect(sanitizeSuggestionUsage("bad")).toEqual({ prompts: [], clicks: [] });
    const clean = sanitizeSuggestionUsage({
      prompts: [{ text: "  keep  ", projectId: "p1", at: "2026-01-01T00:00:01.000Z" }],
      clicks: [
        { label: "  Open  ", prompt: "  Read a.ts  ", projectId: "p1", at: "2026-01-01T00:00:01.000Z" },
        { label: "  ", prompt: "Read b.ts", projectId: "p1", at: "2026-01-01T00:00:02.000Z" },
      ],
    });
    expect(clean.prompts).toEqual([{ text: "keep", projectId: "p1", at: "2026-01-01T00:00:01.000Z" }]);
    expect(clean.clicks).toEqual([
      { label: "Open", prompt: "Read a.ts", projectId: "p1", at: "2026-01-01T00:00:01.000Z" },
    ]);
  });

  it("round-trips through browser localStorage", async () => {
    const store = stubBrowserStorage();
    const usage = addPromptUsage(EMPTY_SUGGESTION_USAGE, { text: "Audit src/a.ts", projectId: "p1", at: "t1" });
    await saveSuggestionUsage(usage);
    const loaded = await loadSuggestionUsage();
    expect(loaded.prompts[0].text).toBe("Audit src/a.ts");
    expect(store.has("pocketcode:suggestion-usage-v1")).toBe(true);
  });

  it("returns empty usage when stored JSON is invalid", async () => {
    const store = stubBrowserStorage();
    store.set("pocketcode:suggestion-usage-v1", "{not json");
    await expect(loadSuggestionUsage()).resolves.toEqual({ prompts: [], clicks: [] });
  });

  it("merges stored history with interim entries without losing older usage", () => {
    const stored = {
      prompts: [{ text: "stored prompt", projectId: "p1", at: "2026-01-01T00:00:00.000Z" }],
      clicks: [
        {
          label: "Stored click",
          prompt: "stored click prompt",
          projectId: "p1",
          at: "2026-01-01T00:00:01.000Z",
        },
      ],
    };
    const interim = addClickUsage(EMPTY_SUGGESTION_USAGE, {
      label: "Fresh click",
      prompt: "fresh prompt",
      projectId: "p1",
      at: "2026-02-01T00:00:00.000Z",
    });
    const merged = mergeSuggestionUsage(stored, interim);
    expect(merged.clicks.map((item) => item.prompt)).toEqual(["fresh prompt", "stored click prompt"]);
    expect(merged.prompts).toEqual(stored.prompts);
  });

  it("dedupes merged entries by keeping the newest timestamp", () => {
    const older = { label: "Same", prompt: "same prompt", projectId: "p1", at: "2026-01-01T00:00:00.000Z" };
    const newer = { label: "Same", prompt: "same prompt", projectId: "p1", at: "2026-02-01T00:00:00.000Z" };
    const merged = mergeSuggestionUsage(
      { prompts: [], clicks: [older] },
      { prompts: [], clicks: [{ ...newer, projectId: "p2" }] },
    );
    expect(merged.clicks).toHaveLength(2);
    const sameProject = mergeSuggestionUsage({ prompts: [], clicks: [older] }, { prompts: [], clicks: [newer] });
    expect(sameProject.clicks).toEqual([newer]);
  });

  it("preserves stored history when a deferred load resolves after an interim click", async () => {
    const stored = {
      prompts: [{ text: "stored prompt", projectId: "p1", at: "2026-01-01T00:00:00.000Z" }],
      clicks: [
        {
          label: "Stored click",
          prompt: "stored click prompt",
          projectId: "p1",
          at: "2026-01-01T00:00:01.000Z",
        },
      ],
    };
    let current = EMPTY_SUGGESTION_USAGE;
    let dirty = false;
    let resolveLoad!: (usage: typeof stored) => void;
    const deferred = new Promise<typeof stored>((resolve) => { resolveLoad = resolve; });
    const pending = deferred.then((loaded) => (dirty ? mergeSuggestionUsage(loaded, current) : loaded));
    current = addClickUsage(current, {
      label: "Fresh click",
      prompt: "fresh prompt",
      projectId: "p1",
      at: "2026-02-01T00:00:00.000Z",
    });
    dirty = true;
    resolveLoad(stored);
    const merged = await pending;
    expect(merged.clicks.map((item) => item.prompt)).toEqual(["fresh prompt", "stored click prompt"]);
    expect(merged.prompts).toEqual(stored.prompts);
  });

  it("resolves without throwing when localStorage.setItem throws", async () => {
    vi.stubGlobal("window", {
      localStorage: {
        getItem: () => null,
        setItem: () => { throw new Error("quota exceeded"); },
        removeItem: () => { throw new Error("unavailable"); },
      },
    });
    await expect(saveSuggestionUsage({ prompts: [], clicks: [] })).resolves.toBeUndefined();
  });
});
