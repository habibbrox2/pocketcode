"use client";

/**
 * Jarvis wake-word assistant hook.
 *
 * Flow (following the OpenUltron / AnaaySampat-jarvis pattern):
 *   listening ("Hey Jarvis") -> awake (capturing the command) ->
 *   instant local answer (time/date/greeting/joke/help/stop) OR
 *   thinking (command sent to the configured provider via onCommand) ->
 *   speaking the reply aloud -> back to listening.
 *
 * Recognition pauses while Jarvis speaks (so it never hears itself), and
 * restarts itself after silence while enabled. STOP cancels speech
 * immediately and returns to wake-word listening.
 */
import { useCallback, useEffect, useRef, useState } from "react";
import { useSpeechRecognition } from "./use-speech-recognition";
import { isDeviceSpeechAvailable, speakDeviceText, stopDeviceSpeech } from "./device-speech";
import {
  detectWakeWord,
  isStopCommand,
  localJarvisResponse,
  parseJarvisCommand,
  spokenExcerpt,
} from "./jarvis-assistant";

export type JarvisState = "off" | "listening" | "awake" | "thinking" | "speaking";

export type JarvisAssistantOptions = {
  /** Recognition language (dictation language or voice language). */
  language: string;
  voiceLanguage: string;
  pitch: number;
  rate: number;
  /** Send a chat command to the provider; resolves false when it was refused. */
  onCommand: (prompt: string) => Promise<boolean>;
  notify: (message: string, error?: boolean) => void;
};

const LISTENING_PROMPT = "Listening for “Hey Jarvis”…";
const WAKE_TIMEOUT_MS = 9_000;
const RESTART_DELAY_MS = 350;

export function useJarvisAssistant(options: JarvisAssistantOptions) {
  const { start: startRecognition, stop: stopRecognition, supported, listening } = useSpeechRecognition();
  const [state, setState] = useState<JarvisState>("off");
  const [preview, setPreview] = useState("");

  const optionsRef = useRef(options);
  const enabledRef = useRef(false);
  const stateRef = useRef<JarvisState>("off");
  const restartTimer = useRef<number | null>(null);
  const wakeTimer = useRef<number | null>(null);

  const setJarvisState = useCallback((next: JarvisState) => {
    stateRef.current = next;
    setState(next);
  }, []);

  const clearRestartTimer = useCallback(() => {
    if (restartTimer.current !== null) window.clearTimeout(restartTimer.current);
    restartTimer.current = null;
  }, []);

  const clearWakeTimer = useCallback(() => {
    if (wakeTimer.current !== null) window.clearTimeout(wakeTimer.current);
    wakeTimer.current = null;
  }, []);

  const actionsRef = useRef<{
    beginListening: () => void;
    armWakeTimeout: () => void;
    execute: (raw: string) => Promise<void>;
    resumeListening: () => void;
  }>(null as unknown as { beginListening: () => void; armWakeTimeout: () => void; execute: (raw: string) => Promise<void>; resumeListening: () => void });

  const stop = () => {
    enabledRef.current = false;
    clearRestartTimer();
    clearWakeTimer();
    stopRecognition();
    void stopDeviceSpeech().catch(() => undefined);
    setJarvisState("off");
    setPreview("");
  };

  function beginListening() {
    if (!enabledRef.current) return;
    startRecognition({
      language: optionsRef.current.language,
      continuous: true,
      onTranscript: (text, final) => {
        if (!enabledRef.current) return;
        const current = stateRef.current;
        if (current === "listening") {
          const wake = detectWakeWord(text);
          if (!wake) return;
          if (final && wake.command) {
            clearWakeTimer();
            void actionsRef.current.execute(wake.command);
            return;
          }
          setJarvisState("awake");
          setPreview(wake.command || "Yes?");
          actionsRef.current.armWakeTimeout();
          return;
        }
        if (current === "awake") {
          const command = (detectWakeWord(text)?.command ?? text).trim();
          if (command) setPreview(command);
          if (final && command) {
            clearWakeTimer();
            void actionsRef.current.execute(command);
          }
        } else if (current === "speaking" && final && isStopCommand(text)) {
          void stopDeviceSpeech().catch(() => undefined);
        }
      },
      onError: (message) => {
        if (!enabledRef.current) return;
        if (message.includes("Speech recognition stopped: no-speech") || message.includes("aborted")) return;
        optionsRef.current.notify(
          message.includes("permission")
            ? message
            : `Jarvis voice input stopped: ${message}`,
          true,
        );
        stop();
      },
      onEnd: () => {
        if (!enabledRef.current) return;
        if (stateRef.current === "listening" || stateRef.current === "awake") {
          clearRestartTimer();
          restartTimer.current = window.setTimeout(() => actionsRef.current.beginListening(), RESTART_DELAY_MS);
        }
      },
    });
  }

  function armWakeTimeout() {
    clearWakeTimer();
    wakeTimer.current = window.setTimeout(() => {
      if (!enabledRef.current || stateRef.current !== "awake") return;
      setJarvisState("listening");
      setPreview(LISTENING_PROMPT);
      // Fresh recognition session so the accumulated transcript (which still
      // contains the wake word) cannot retrigger Jarvis with stale words.
      stopRecognition();
      window.setTimeout(() => actionsRef.current.beginListening(), 80);
    }, WAKE_TIMEOUT_MS);
  }

  function resumeListening() {
    if (!enabledRef.current) return;
    clearWakeTimer();
    clearRestartTimer();
    setJarvisState("listening");
    setPreview(LISTENING_PROMPT);
    beginListening();
  }

  async function speakAndResume(text: string) {
    setJarvisState("speaking");
    setPreview("");
    stopRecognition();
    try {
      await speakDeviceText({
        text,
        language: optionsRef.current.voiceLanguage,
        pitch: optionsRef.current.pitch,
        rate: optionsRef.current.rate,
      });
    } catch (error) {
      optionsRef.current.notify(error instanceof Error ? error.message : "Speech synthesis failed.", true);
    }
    if (enabledRef.current) resumeListening();
  }

  async function execute(raw: string) {
    const parsed = parseJarvisCommand(raw);
    if (parsed.kind === "empty") {
      resumeListening();
      return;
    }
    if (parsed.kind === "local") {
      if (parsed.intent === "stop") {
        await stopDeviceSpeech().catch(() => undefined);
        if (enabledRef.current) resumeListening();
        return;
      }
      await speakAndResume(localJarvisResponse(parsed.intent));
      return;
    }
    clearWakeTimer();
    setJarvisState("thinking");
    setPreview(parsed.prompt);
    stopRecognition();
    let accepted = false;
    try {
      accepted = await optionsRef.current.onCommand(parsed.prompt);
    } catch {
      accepted = false;
    }
    if (!enabledRef.current) return;
    if (!accepted) {
      await speakAndResume("Sorry, I couldn't send that. Please check your provider connection, then try again.");
    }
    // When accepted, the host calls speakReply() with the assistant's text.
  }

  // Keep the cross-call action refs pointing at the latest closures.
  useEffect(() => {
    optionsRef.current = options;
    actionsRef.current = { beginListening, armWakeTimeout, execute, resumeListening };
  });

  const start = () => {
    if (enabledRef.current) return true;
    if (!supported) {
      optionsRef.current.notify("Speech recognition is not available in this browser or Android WebView.", true);
      return false;
    }
    if (!isDeviceSpeechAvailable()) {
      optionsRef.current.notify("Speech synthesis is unavailable on this device.", true);
      return false;
    }
    enabledRef.current = true;
    setJarvisState("listening");
    setPreview(LISTENING_PROMPT);
    actionsRef.current.beginListening();
    return true;
  };

  /** Cancel the current spoken reply (the speak promise settling resumes listening). */
  const stopSpeaking = () => {
    if (stateRef.current !== "speaking") return;
    void stopDeviceSpeech().catch(() => undefined);
  };

  /** Speak the provider's reply; only valid right after onCommand accepted a prompt. */
  const speakReply = async (content: string) => {
    if (!enabledRef.current || stateRef.current !== "thinking") return false;
    const excerpt = spokenExcerpt(content);
    if (!excerpt) {
      actionsRef.current.resumeListening();
      return true;
    }
    setJarvisState("speaking");
    setPreview("");
    stopRecognition();
    try {
      await speakDeviceText({
        text: excerpt,
        language: optionsRef.current.voiceLanguage,
        pitch: optionsRef.current.pitch,
        rate: optionsRef.current.rate,
      });
    } catch (error) {
      optionsRef.current.notify(error instanceof Error ? error.message : "Speech synthesis failed.", true);
    }
    if (enabledRef.current) actionsRef.current.resumeListening();
    return true;
  };

  useEffect(() => {
    return () => {
      enabledRef.current = false;
      clearRestartTimer();
      clearWakeTimer();
      stopRecognition();
    };
  }, [stopRecognition, clearRestartTimer, clearWakeTimer]);

  return {
    state,
    preview,
    supported: supported,
    listening: listening,
    start,
    stop,
    stopSpeaking,
    speakReply,
  };
}
