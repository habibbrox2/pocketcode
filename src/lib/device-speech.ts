"use client";

import { Capacitor, registerPlugin } from "@capacitor/core";

const DeviceSpeech = registerPlugin<{
  speak: (options: { text: string; language: string; pitch: number; rate: number }) => Promise<{ speaking: boolean }>;
  stop: () => Promise<{ speaking: boolean }>;
}>("DeviceSpeech");

function usesNativeSpeech() {
  return Capacitor.getPlatform() === "android";
}

export function isDeviceSpeechAvailable() {
  if (usesNativeSpeech()) return true;
  return typeof window !== "undefined" && "speechSynthesis" in window;
}

export async function speakDeviceText(options: { text: string; language: string; pitch: number; rate: number }) {
  if (usesNativeSpeech()) {
    await DeviceSpeech.speak(options);
    return;
  }
  if (typeof window === "undefined" || !("speechSynthesis" in window)) {
    throw new Error("Speech synthesis is unavailable on this device.");
  }
  await new Promise<void>((resolve, reject) => {
    const synth = window.speechSynthesis;
    synth.cancel();
    const utterance = new SpeechSynthesisUtterance(options.text);
    utterance.lang = options.language;
    utterance.pitch = options.pitch;
    utterance.rate = options.rate;
    let settled = false;
    const finish = (error?: Error) => {
      if (settled) return;
      settled = true;
      if (error) reject(error);
      else resolve();
    };
    utterance.onend = () => finish();
    utterance.onerror = (event) => {
      const code = event.error;
      if (code === "interrupted" || code === "canceled") finish();
      else finish(new Error("Speech synthesis failed."));
    };
    synth.speak(utterance);
  });
}

export async function stopDeviceSpeech() {
  if (usesNativeSpeech()) {
    try {
      await DeviceSpeech.stop();
    } catch {
      // The native speech engine may not have finished initializing yet.
    }
    return;
  }
  if (typeof window !== "undefined" && "speechSynthesis" in window) window.speechSynthesis.cancel();
}
