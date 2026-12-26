"use client";

import { Capacitor, registerPlugin } from "@capacitor/core";
import { isEmbeddedLocalOrigin } from "@/lib/api-client";

export type BackupStatus = {
  supported: boolean;
  enabled: boolean;
  lastBackupAt: string | null;
  lastError: string | null;
  folderName: string | null;
};

export type BackupFolderInfo = {
  folderName: string;
  hasExistingBackup: boolean;
};

export type ClearAllResult = {
  cleared: boolean;
  backupRemains: boolean;
};

export const MIN_BACKUP_PASSPHRASE_LENGTH = 8;

const UNAVAILABLE_MESSAGE = "Device backup is available only in the Android runtime app.";

type DeviceBackupPlugin = {
  getStatus: () => Promise<BackupStatus>;
  chooseFolder: () => Promise<BackupFolderInfo>;
  setup: (options: { passphrase: string; replaceExisting: boolean }) => Promise<BackupStatus>;
  restore: (options: { passphrase: string }) => Promise<BackupStatus>;
  deleteBackup: () => Promise<BackupStatus>;
  syncNow: () => Promise<BackupStatus>;
  requestSync: () => Promise<{ ok: boolean }>;
  clearAll: (options: { deviceOnly: boolean }) => Promise<ClearAllResult>;
};

const NativeDeviceBackup = registerPlugin<DeviceBackupPlugin>("DeviceBackup");

function toError(error: unknown): Error {
  if (error instanceof Error) return error;
  if (error && typeof error === "object" && "message" in error) {
    const message = (error as { message?: unknown }).message;
    if (typeof message === "string") return new Error(message);
  }
  return new Error(String(error));
}

export function validateBackupPassphrase(passphrase: string, confirmation?: string): string | null {
  if (passphrase.length < MIN_BACKUP_PASSPHRASE_LENGTH) {
    return "Backup passphrase must be at least 8 characters.";
  }
  if (confirmation !== undefined && confirmation !== passphrase) {
    return "Passphrases do not match.";
  }
  return null;
}

export function deviceBackupAvailable(): boolean {
  return Capacitor.isNativePlatform() && isEmbeddedLocalOrigin() && Capacitor.isPluginAvailable("DeviceBackup");
}

async function callPlugin<T>(operation: () => Promise<T>): Promise<T> {
  if (!deviceBackupAvailable()) throw new Error(UNAVAILABLE_MESSAGE);
  try {
    return await operation();
  } catch (error) {
    throw toError(error);
  }
}

export async function getDeviceBackupStatus(): Promise<BackupStatus | null> {
  if (!deviceBackupAvailable()) return null;
  try {
    return await NativeDeviceBackup.getStatus();
  } catch (error) {
    throw toError(error);
  }
}

export function chooseBackupFolder(): Promise<BackupFolderInfo> {
  return callPlugin(() => NativeDeviceBackup.chooseFolder());
}

export function setupDeviceBackup(passphrase: string, replaceExisting?: boolean): Promise<BackupStatus> {
  return callPlugin(() => NativeDeviceBackup.setup({ passphrase, replaceExisting: Boolean(replaceExisting) }));
}

export function restoreFromDeviceBackup(passphrase: string): Promise<BackupStatus> {
  return callPlugin(() => NativeDeviceBackup.restore({ passphrase }));
}

export function deleteDeviceBackup(): Promise<BackupStatus> {
  return callPlugin(() => NativeDeviceBackup.deleteBackup());
}

export function backupNow(): Promise<BackupStatus> {
  return callPlugin(() => NativeDeviceBackup.syncNow());
}

export async function requestDeviceBackupSync(): Promise<void> {
  try {
    if (!deviceBackupAvailable()) return;
    await NativeDeviceBackup.requestSync();
  } catch {
    // Sync nudges are best-effort; backup scheduling reports its own errors in status.
  }
}

export function clearAllDeviceData(deviceOnly?: boolean): Promise<ClearAllResult> {
  return callPlugin(() => NativeDeviceBackup.clearAll({ deviceOnly: Boolean(deviceOnly) }));
}
