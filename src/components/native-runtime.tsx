"use client";

import { useEffect } from "react";
import { Capacitor } from "@capacitor/core";
import { Haptics, ImpactStyle } from "@capacitor/haptics";
import { StatusBar, Style } from "@capacitor/status-bar";

export function NativeRuntime() {
  useEffect(() => {
    if ("serviceWorker" in navigator && !Capacitor.isNativePlatform()) {
      navigator.serviceWorker.register("/sw.js").catch(() => {
        // The app remains fully usable when a browser blocks service workers.
      });
    }
    if (Capacitor.isNativePlatform()) {
      StatusBar.setOverlaysWebView({ overlay: false }).catch(() => undefined);
      StatusBar.setStyle({ style: Style.Dark }).catch(() => undefined);
      StatusBar.setBackgroundColor({ color: "#0b0c0e" }).catch(() => undefined);
    }
  }, []);
  return null;
}

export function nativeImpact(strength: "light" | "medium" = "light") {
  if (!Capacitor.isNativePlatform()) return;
  Haptics.impact({ style: strength === "medium" ? ImpactStyle.Medium : ImpactStyle.Light }).catch(
    () => undefined,
  );
}

export const isNativeAndroid = () => Capacitor.getPlatform() === "android";
