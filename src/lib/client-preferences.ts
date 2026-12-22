"use client";

import { Capacitor } from "@capacitor/core";
import { Preferences } from "@capacitor/preferences";

const KEY = "pocket-harness-workspace-v1";

export type WorkspacePreferences = {
  sessionId?: string;
  tab?: "chat" | "files" | "runs" | "settings";
  selectedPath?: string;
};

export async function readWorkspacePreferences(): Promise<WorkspacePreferences> {
  try {
    const raw = Capacitor.isNativePlatform()
      ? (await Preferences.get({ key: KEY })).value
      : window.localStorage.getItem(KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw) as WorkspacePreferences;
    return parsed && typeof parsed === "object" ? parsed : {};
  } catch {
    return {};
  }
}

export async function writeWorkspacePreferences(value: WorkspacePreferences) {
  const raw = JSON.stringify(value);
  try {
    if (Capacitor.isNativePlatform()) await Preferences.set({ key: KEY, value: raw });
    else window.localStorage.setItem(KEY, raw);
  } catch {
    // Persistence is best-effort when browser storage is unavailable.
  }
}
