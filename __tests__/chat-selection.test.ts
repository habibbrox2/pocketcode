import { readFileSync } from "node:fs";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  DEFAULT_CHAT_SELECTION,
  loadChatSelection,
  saveChatSelection,
  shouldPersistChatSelection,
} from "@/lib/chat-selection";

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

describe("chat selection", () => {
  it("round-trips through browser localStorage", async () => {
    const store = stubBrowserStorage();
    const selection = {
      providerId: "prov-1",
      model: "gpt-test",
      mode: "reasoning" as const,
      contextId: "proj-1",
      sessionId: "sess-1",
    };
    await saveChatSelection(selection);
    expect(store.has("pocketcode:chat-selection")).toBe(true);
    await expect(loadChatSelection()).resolves.toEqual(selection);
  });

  it("returns the default selection when stored JSON is invalid", async () => {
    const store = stubBrowserStorage();
    store.set("pocketcode:chat-selection", "{not json");
    await expect(loadChatSelection()).resolves.toEqual({ ...DEFAULT_CHAT_SELECTION });
  });

  it("returns the default selection when nothing is stored", async () => {
    stubBrowserStorage();
    await expect(loadChatSelection()).resolves.toEqual({ ...DEFAULT_CHAT_SELECTION });
  });

  it("preserves providerId, model, reasoning mode, contextId, and sessionId", async () => {
    const store = stubBrowserStorage();
    store.set(
      "pocketcode:chat-selection",
      JSON.stringify({
        providerId: "prov-1",
        model: "gpt-test",
        mode: "reasoning",
        contextId: "proj-1",
        sessionId: "sess-1",
      }),
    );
    await expect(loadChatSelection()).resolves.toEqual({
      providerId: "prov-1",
      model: "gpt-test",
      mode: "reasoning",
      contextId: "proj-1",
      sessionId: "sess-1",
    });
  });

  it("gates persistence until the startup selection load resolves", () => {
    expect(shouldPersistChatSelection(false)).toBe(false);
    expect(shouldPersistChatSelection(true)).toBe(true);
    const workspace = readFileSync("src/components/workspace.tsx", "utf8");
    expect(workspace).toMatch(
      /if \(!shouldPersistChatSelection\(chatSelectionLoaded\)\) return;\s*void saveChatSelection\(chatSelection\);/,
    );
    const loadIndex = workspace.indexOf("setChatSelection(loadedSelection)");
    const loadedIndex = workspace.indexOf("setChatSelectionLoaded(true)");
    expect(loadIndex).toBeGreaterThan(-1);
    expect(loadedIndex).toBeGreaterThan(loadIndex);
  });

  it("falls back to fast mode and drops invalid field types", async () => {
    const store = stubBrowserStorage();
    store.set(
      "pocketcode:chat-selection",
      JSON.stringify({
        providerId: 42,
        model: 7,
        mode: "turbo",
        contextId: null,
        sessionId: ["bad"],
      }),
    );
    await expect(loadChatSelection()).resolves.toEqual({
      providerId: undefined,
      model: "",
      mode: "fast",
      contextId: undefined,
      sessionId: undefined,
    });
  });
});
