import { Capacitor } from "@capacitor/core";
import { Preferences } from "@capacitor/preferences";

function hasBrowserStorage(): boolean {
  return typeof window !== "undefined" && Boolean(window.localStorage);
}

export async function readDeviceValue(key: string): Promise<string | null> {
  try {
    if (Capacitor.isNativePlatform()) return (await Preferences.get({ key })).value;
    return hasBrowserStorage() ? window.localStorage.getItem(key) : null;
  } catch {
    return null;
  }
}

export async function writeDeviceValue(key: string, value: string): Promise<void> {
  try {
    if (Capacitor.isNativePlatform()) await Preferences.set({ key, value });
    else if (hasBrowserStorage()) window.localStorage.setItem(key, value);
  } catch {
    // Persistence is best-effort when storage is unavailable.
  }
}

export async function removeDeviceValue(key: string): Promise<void> {
  try {
    if (Capacitor.isNativePlatform()) await Preferences.remove({ key });
    else if (hasBrowserStorage()) window.localStorage.removeItem(key);
  } catch {
    // Persistence is best-effort when storage is unavailable.
  }
}
