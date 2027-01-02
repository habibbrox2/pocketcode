import type { ChatMode } from "./provider";
import { readDeviceValue, writeDeviceValue } from "./device-storage";
import { requestDeviceBackupSync } from "./device-backup";

export type { ChatMode };

/**
 * Chat modes include "direct" (shown as "Assistant"): the default general
 * AI chat — a plain conversation with no tools (agent maps it to no provider
 * params). "fast"/"reasoning" are the opt-in coding-agent modes.
 */
export type ChatSelectionMode = ChatMode | "direct";

export type ChatSelection = {
  providerId?: string;
  model: string;
  mode: ChatSelectionMode;
  contextId?: string;
  sessionId?: string;
};

const STORAGE_KEY = "pocketcode:chat-selection";

export const DEFAULT_CHAT_SELECTION: ChatSelection = {
  model: "",
  mode: "direct",
};

export async function loadChatSelection(): Promise<ChatSelection> {
  try {
    const raw = await readDeviceValue(STORAGE_KEY);
    if (!raw) return { ...DEFAULT_CHAT_SELECTION };
    const parsed = JSON.parse(raw) as Partial<ChatSelection> | null;
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return { ...DEFAULT_CHAT_SELECTION };
    return {
      providerId: typeof parsed.providerId === "string" ? parsed.providerId : undefined,
      model: typeof parsed.model === "string" ? parsed.model : "",
      // Keep an explicitly chosen mode; a missing/invalid one falls back to
      // the default general-assistant ("direct") mode.
      mode: parsed.mode === "fast" || parsed.mode === "reasoning" || parsed.mode === "direct" ? parsed.mode : DEFAULT_CHAT_SELECTION.mode,
      contextId: typeof parsed.contextId === "string" ? parsed.contextId : undefined,
      sessionId: typeof parsed.sessionId === "string" ? parsed.sessionId : undefined,
    };
  } catch {
    return { ...DEFAULT_CHAT_SELECTION };
  }
}

export async function saveChatSelection(selection: ChatSelection): Promise<void> {
  try {
    await writeDeviceValue(STORAGE_KEY, JSON.stringify(selection));
    void requestDeviceBackupSync();
  } catch {
    // Storage can be unavailable (private mode); selection still works in-memory.
  }
}

/** Persistence must wait until the startup load has applied the stored selection. */
export function shouldPersistChatSelection(loaded: boolean): boolean {
  return loaded;
}

/** Valid default model for a provider: its own configured model. */
export function defaultModelForProvider(provider?: { id: string; model: string } | null): string {
  return provider?.model ?? "";
}
