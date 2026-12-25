import type { ChatMode } from "./provider";

export type { ChatMode };

export type ChatSelection = {
  providerId?: string;
  model: string;
  mode: ChatMode;
  contextId?: string;
  sessionId?: string;
};

const STORAGE_KEY = "pocketcode:chat-selection";

export const DEFAULT_CHAT_SELECTION: ChatSelection = {
  model: "",
  mode: "fast",
};

export function loadChatSelection(): ChatSelection {
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (!raw) return { ...DEFAULT_CHAT_SELECTION };
    const parsed = JSON.parse(raw) as Partial<ChatSelection>;
    return {
      providerId: typeof parsed.providerId === "string" ? parsed.providerId : undefined,
      model: typeof parsed.model === "string" ? parsed.model : "",
      mode: parsed.mode === "reasoning" ? "reasoning" : "fast",
      contextId: typeof parsed.contextId === "string" ? parsed.contextId : undefined,
      sessionId: typeof parsed.sessionId === "string" ? parsed.sessionId : undefined,
    };
  } catch {
    return { ...DEFAULT_CHAT_SELECTION };
  }
}

export function saveChatSelection(selection: ChatSelection): void {
  try {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(selection));
  } catch {
    // Storage can be unavailable (private mode); selection still works in-memory.
  }
}

/** Valid default model for a provider: its own configured model. */
export function defaultModelForProvider(provider?: { id: string; model: string } | null): string {
  return provider?.model ?? "";
}
