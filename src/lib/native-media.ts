"use client";

import { Capacitor, registerPlugin } from "@capacitor/core";

const MediaPermissions = registerPlugin<{
  requestAccess: () => Promise<{ camera: string; microphone: string }>;
}>("MediaPermissions");

export async function requestNativeMediaPermissions() {
  if (!Capacitor.isNativePlatform()) return { camera: "granted", microphone: "granted" };
  return MediaPermissions.requestAccess();
}
