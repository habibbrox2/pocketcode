"use client";

import { registerPlugin } from "@capacitor/core";

export const NativeAppLock = registerPlugin<{
  canAuthenticate: () => Promise<{ available: boolean; status: number }>;
  authenticate: () => Promise<{ authenticated: boolean }>;
}>("AppLock");
