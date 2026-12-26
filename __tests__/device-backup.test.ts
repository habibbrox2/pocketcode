import { afterEach, describe, expect, it, vi } from "vitest";

afterEach(() => {
  vi.unstubAllGlobals();
  vi.doUnmock("@capacitor/core");
  vi.doUnmock("@/lib/api-client");
  vi.doUnmock("@/lib/device-backup");
  vi.resetModules();
});

describe("backup passphrase validation", () => {
  it("requires at least 8 characters and matching confirmation", async () => {
    const mod = await import("@/lib/device-backup");
    expect(mod.validateBackupPassphrase("short")).toBe("Backup passphrase must be at least 8 characters.");
    expect(mod.validateBackupPassphrase("longenough", "different")).toBe("Passphrases do not match.");
    expect(mod.validateBackupPassphrase("longenough", "longenough")).toBeNull();
  });
});

describe("device backup bridge", () => {
  it("is unavailable outside the embedded native runtime", async () => {
    vi.doMock("@capacitor/core", () => ({
      Capacitor: { isNativePlatform: () => false, isPluginAvailable: () => false },
      registerPlugin: () => ({}),
    }));
    vi.doMock("@/lib/api-client", () => ({ isEmbeddedLocalOrigin: () => false }));
    const mod = await import("@/lib/device-backup");
    expect(mod.deviceBackupAvailable()).toBe(false);
    await expect(mod.getDeviceBackupStatus()).resolves.toBeNull();
    await expect(mod.chooseBackupFolder()).rejects.toThrow(/Android runtime app/i);
  });

  it("delegates to the native plugin when available", async () => {
    const plugin = {
      getStatus: vi.fn(async () => ({ supported: true, enabled: true, lastBackupAt: "now", lastError: null, folderName: "PocketCode" })),
      chooseFolder: vi.fn(async () => ({ folderName: "PocketCode", hasExistingBackup: false })),
      setup: vi.fn(async () => ({ supported: true, enabled: true, lastBackupAt: "now", lastError: null, folderName: "PocketCode" })),
      restore: vi.fn(async () => ({ supported: true, enabled: true, lastBackupAt: "now", lastError: null, folderName: "PocketCode" })),
      deleteBackup: vi.fn(async () => ({ supported: true, enabled: false, lastBackupAt: null, lastError: null, folderName: null })),
      syncNow: vi.fn(async () => ({ supported: true, enabled: true, lastBackupAt: "now", lastError: null, folderName: "PocketCode" })),
      requestSync: vi.fn(async () => ({ ok: true })),
      clearAll: vi.fn(async () => ({ cleared: true, backupRemains: false })),
    };
    vi.doMock("@capacitor/core", () => ({
      Capacitor: { isNativePlatform: () => true, isPluginAvailable: () => true },
      registerPlugin: () => plugin,
    }));
    vi.doMock("@/lib/api-client", () => ({ isEmbeddedLocalOrigin: () => true }));
    const mod = await import("@/lib/device-backup");
    expect(mod.deviceBackupAvailable()).toBe(true);
    await expect(mod.getDeviceBackupStatus()).resolves.toMatchObject({ enabled: true });
    await expect(mod.chooseBackupFolder()).resolves.toEqual({ folderName: "PocketCode", hasExistingBackup: false });
    await mod.setupDeviceBackup("longenough");
    expect(plugin.setup).toHaveBeenCalledWith({ passphrase: "longenough", replaceExisting: false });
    await mod.requestDeviceBackupSync();
    expect(plugin.requestSync).toHaveBeenCalled();
    await expect(mod.clearAllDeviceData(true)).resolves.toEqual({ cleared: true, backupRemains: false });
  });

  it("rejects every non-status operation when unavailable", async () => {
    vi.doMock("@capacitor/core", () => ({
      Capacitor: { isNativePlatform: () => false, isPluginAvailable: () => false },
      registerPlugin: () => ({}),
    }));
    vi.doMock("@/lib/api-client", () => ({ isEmbeddedLocalOrigin: () => false }));
    const mod = await import("@/lib/device-backup");
    const message = /^Device backup is available only in the Android runtime app\.$/;
    await expect(mod.chooseBackupFolder()).rejects.toThrow(message);
    await expect(mod.setupDeviceBackup("longenough")).rejects.toThrow(message);
    await expect(mod.restoreFromDeviceBackup("longenough")).rejects.toThrow(message);
    await expect(mod.deleteDeviceBackup()).rejects.toThrow(message);
    await expect(mod.backupNow()).rejects.toThrow(message);
    await expect(mod.clearAllDeviceData()).rejects.toThrow(message);
    await expect(mod.requestDeviceBackupSync()).resolves.toBeUndefined();
  });

  it("forwards arguments, maps plugin errors, and swallows sync nudge errors", async () => {
    const status = { supported: true, enabled: true, lastBackupAt: "now", lastError: null, folderName: "PocketCode" };
    const plugin = {
      getStatus: vi.fn(async () => status),
      chooseFolder: vi.fn(async () => {
        throw { message: "Folder selection was cancelled." };
      }),
      setup: vi.fn(async () => status),
      restore: vi.fn(async () => status),
      deleteBackup: vi.fn(async () => status),
      syncNow: vi.fn(async () => status),
      requestSync: vi.fn(async () => {
        throw new Error("sync unavailable");
      }),
      clearAll: vi.fn(async () => ({ cleared: false, backupRemains: true })),
    };
    vi.doMock("@capacitor/core", () => ({
      Capacitor: { isNativePlatform: () => true, isPluginAvailable: () => true },
      registerPlugin: () => plugin,
    }));
    vi.doMock("@/lib/api-client", () => ({ isEmbeddedLocalOrigin: () => true }));
    const mod = await import("@/lib/device-backup");
    await mod.setupDeviceBackup("longenough", true);
    expect(plugin.setup).toHaveBeenCalledWith({ passphrase: "longenough", replaceExisting: true });
    await expect(mod.restoreFromDeviceBackup("longenough")).resolves.toEqual(status);
    expect(plugin.restore).toHaveBeenCalledWith({ passphrase: "longenough" });
    await expect(mod.deleteDeviceBackup()).resolves.toEqual(status);
    expect(plugin.deleteBackup).toHaveBeenCalled();
    await expect(mod.backupNow()).resolves.toEqual(status);
    expect(plugin.syncNow).toHaveBeenCalled();
    await expect(mod.clearAllDeviceData()).resolves.toEqual({ cleared: false, backupRemains: true });
    expect(plugin.clearAll).toHaveBeenCalledWith({ deviceOnly: false });
    await expect(mod.chooseBackupFolder()).rejects.toThrow("Folder selection was cancelled.");
    await expect(mod.chooseBackupFolder()).rejects.toBeInstanceOf(Error);
    await expect(mod.requestDeviceBackupSync()).resolves.toBeUndefined();
  });
});

describe("device backup sync nudges", () => {
  it("requests a backup after successful preference, chat selection, and suggestion writes", async () => {
    const requestDeviceBackupSync = vi.fn(async () => undefined);
    vi.doMock("@/lib/device-backup", () => ({ requestDeviceBackupSync }));
    const store = new Map<string, string>();
    vi.stubGlobal("window", {
      localStorage: {
        getItem: (key: string) => store.get(key) ?? null,
        setItem: (key: string, value: string) => store.set(key, value),
        removeItem: (key: string) => store.delete(key),
      },
    });
    const preferences = await import("@/lib/client-preferences");
    const chatSelection = await import("@/lib/chat-selection");
    const suggestionUsage = await import("@/lib/suggestion-usage");
    await preferences.writeWorkspacePreferences({ selectedPath: "src" });
    await chatSelection.saveChatSelection({ model: "gpt-test", mode: "fast" });
    await suggestionUsage.saveSuggestionUsage({ prompts: [], clicks: [] });
    expect(requestDeviceBackupSync).toHaveBeenCalledTimes(3);
  });
});
