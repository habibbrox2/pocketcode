"use client";

import { Capacitor } from "@capacitor/core";
import { Preferences } from "@capacitor/preferences";
import { isLoopbackApiBase, normalizeApiBase } from "./api-client";
import { requestDeviceBackupSync } from "./device-backup";

const KEY = "pocket-harness-workspace-v1";
const SERVER_KEY = "pocket-harness-server-url-v1";

export type WorkspacePreferences = {
  sessionId?: string;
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
    void requestDeviceBackupSync();
  } catch {
    // Persistence is best-effort when browser storage is unavailable.
  }
}

export async function readServerUrl(): Promise<string | undefined> {
  try {
    const raw = Capacitor.isNativePlatform()
      ? (await Preferences.get({ key: SERVER_KEY })).value
      : window.localStorage.getItem(SERVER_KEY);
    if (!raw) return undefined;
    const normalized = normalizeApiBase(raw) || undefined;
    if (Capacitor.isNativePlatform() && normalized && !normalized.startsWith("https://") && !isLoopbackApiBase(normalized)) return undefined;
    return normalized;
  } catch {
    return undefined;
  }
}

export async function writeServerUrl(value: string) {
  try {
    if (Capacitor.isNativePlatform()) await Preferences.set({ key: SERVER_KEY, value });
    else window.localStorage.setItem(SERVER_KEY, value);
  } catch {
    // Persistence is best-effort when browser storage is unavailable.
  }
}
