"use client";

import { useEffect } from "react";
import { Capacitor } from "@capacitor/core";
import { Haptics, ImpactStyle } from "@capacitor/haptics";
import { StatusBar, Style } from "@capacitor/status-bar";
import { App as CapacitorApp } from "@capacitor/app";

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
      // Hardware/gesture back: Capacitor suppresses its default WebView
      // goBack/exit while a backButton listener exists, so the app owns
      // back handling (layer-by-layer close, then double-back-to-exit).
      // ChatView overlays capture the event first (see chat-view.tsx).
      let disposed = false;
      const removers: Array<() => void> = [];
      const track = (remover: () => void) => { if (disposed) remover(); else removers.push(remover); };
      void CapacitorApp.addListener("backButton", () => {
        window.dispatchEvent(new CustomEvent("pocket:back"));
      }).then((handle) => track(() => { void handle.remove(); })).catch(() => undefined);
      void CapacitorApp.addListener("appUrlOpen", (event) => {
        window.dispatchEvent(new CustomEvent("pocket:open-url", { detail: { url: event.url } }));
      }).then((handle) => track(() => { void handle.remove(); })).catch(() => undefined);
      return () => {
        disposed = true;
        removers.forEach((remove) => remove());
      };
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
