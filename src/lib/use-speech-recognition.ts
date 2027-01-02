"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { Capacitor } from "@capacitor/core";
import { requestNativeMediaPermissions } from "./native-media";

type RecognitionResult = { isFinal: boolean; 0: { transcript: string } };
type RecognitionEvent = { resultIndex: number; results: ArrayLike<RecognitionResult> };
type RecognitionError = { error: string };
type Recognition = {
  lang: string;
  continuous: boolean;
  interimResults: boolean;
  onresult: ((event: RecognitionEvent) => void) | null;
  onerror: ((event: RecognitionError) => void) | null;
  onend: (() => void) | null;
  start: () => void;
  stop: () => void;
  abort: () => void;
};
type RecognitionConstructor = new () => Recognition;

export function useSpeechRecognition() {
  const [listening, setListening] = useState(false);
  const [supported] = useState(() => {
    if (typeof window === "undefined") return false;
    const scope = window as unknown as { SpeechRecognition?: RecognitionConstructor; webkitSpeechRecognition?: RecognitionConstructor };
    return Boolean(scope.SpeechRecognition || scope.webkitSpeechRecognition);
  });
  const recognition = useRef<Recognition | null>(null);

  useEffect(() => {
    return () => recognition.current?.abort();
  }, []);

  const stop = useCallback(() => {
    recognition.current?.stop();
    setListening(false);
  }, []);

  const start = useCallback((options: {
    language: string;
    continuous?: boolean;
    onTranscript: (text: string, final: boolean) => void;
    onError: (message: string) => void;
    /** Fires when the recognition session ends (incl. auto-stop on silence). */
    onEnd?: () => void;
  }) => {
    const scope = window as unknown as { SpeechRecognition?: RecognitionConstructor; webkitSpeechRecognition?: RecognitionConstructor };
    const Constructor = scope.SpeechRecognition || scope.webkitSpeechRecognition;
    if (!Constructor) { options.onError("Speech recognition is not available in this browser or Android WebView."); return false; }
    recognition.current?.abort();
    const instance = new Constructor();
    recognition.current = instance;
    instance.lang = options.language;
    instance.continuous = options.continuous ?? false;
    instance.interimResults = true;
    let finalText = "";
    instance.onresult = (event) => {
      let interim = "";
      for (let index = event.resultIndex; index < event.results.length; index += 1) {
        const result = event.results[index];
        if (result.isFinal) finalText += `${result[0].transcript} `;
        else interim += result[0].transcript;
      }
      options.onTranscript(`${finalText}${interim}`.trim(), interim.length === 0 && finalText.length > 0);
    };
    instance.onerror = (event) => {
      setListening(false);
      options.onError(event.error === "not-allowed" ? "Microphone permission was denied. Enable it in system settings." : `Speech recognition stopped: ${event.error}`);
    };
    instance.onend = () => { setListening(false); options.onEnd?.(); };
    const begin = () => {
      try { instance.start(); setListening(true); }
      catch { options.onError("Could not start the microphone. Another recognition session may be active."); }
    };
    if (Capacitor.isNativePlatform()) {
      requestNativeMediaPermissions().then((permissions) => {
        if (permissions.microphone === "granted") begin();
        else options.onError("Microphone permission was denied. Enable it in system settings.");
      }).catch(() => options.onError("Could not request Android microphone permission."));
    } else begin();
    return true;
  }, []);

  return { listening, supported, start, stop };
}
