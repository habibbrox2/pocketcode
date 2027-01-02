"use client";

/**
 * Jarvis wake-word assistant hook.
 *
 * Flow (following the OpenUltron / AnaaySampat-jarvis pattern):
 *   listening ("Hey Jarvis") -> awake (capturing the command, or a
 *   follow-up question within seconds of the last reply) -> instant local
 *   answers (time/date/greeting/joke/help/repeat/battery/navigation) and/or
 *   thinking (command sent to the configured provider via onCommand) ->
 *   speaking the reply aloud -> follow-up window -> wake listening.
 *
 * One utterance may chain several commands ("what time is it and then tell
 * me a joke"): local answers are spoken together, chat parts go to the
 * provider once. Recognition pauses while Jarvis speaks (so it never hears
 * itself) and restarts itself after silence while enabled. "Stop" cancels
 * speech; "stop listening" turns Jarvis off after a goodbye.
 */
import { useCallback, useEffect, useRef, useState } from "react";
import { useSpeechRecognition } from "./use-speech-recognition";
import { isDeviceSpeechAvailable, speakDeviceText, stopDeviceSpeech } from "./device-speech";
import {
  JARVIS_TAB_TARGETS,
  detectWakeWord,
  isStopCommand,
  localJarvisResponse,
  parseJarvisUtterance,
  spokenExcerpt,
  type JarvisNavTarget,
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
  /** Open an app destination ("open files", "open voice", …); optional. */
  onNavigate?: (target: JarvisNavTarget) => void;
  notify: (message: string, error?: boolean) => void;
};

const LISTENING_PROMPT = "Listening for “Hey Jarvis”…";
const FOLLOWUP_PROMPT = "Ask a follow-up — no wake word needed…";
const WAKE_TIMEOUT_MS = 9_000;
const FOLLOWUP_TIMEOUT_MS = 12_000;
const RESTART_DELAY_MS = 350;

type JarvisActions = {
  beginListening: () => void;
  armWakeTimeout: (ms?: number) => void;
  execute: (raw: string) => Promise<void>;
  resumeListening: () => void;
};

export function useJarvisAssistant(options: JarvisAssistantOptions) {
  const { start: startRecognition, stop: stopRecognition, supported, listening } = useSpeechRecognition();
  const [state, setState] = useState<JarvisState>("off");
  const [preview, setPreview] = useState("");

  const optionsRef = useRef(options);
  const enabledRef = useRef(false);
  const stateRef = useRef<JarvisState>("off");
  const restartTimer = useRef<number | null>(null);
  const wakeTimer = useRef<number | null>(null);
  const lastSpokenRef = useRef<string | null>(null);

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

  const actionsRef = useRef<JarvisActions>(null as unknown as JarvisActions);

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
          // Awake covers both the initial capture and the follow-up window,
          // where no wake word is required.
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

  function armWakeTimeout(ms: number = WAKE_TIMEOUT_MS) {
    clearWakeTimer();
    wakeTimer.current = window.setTimeout(() => {
      if (!enabledRef.current || stateRef.current !== "awake") return;
      setJarvisState("listening");
      setPreview(LISTENING_PROMPT);
      // Fresh recognition session so the accumulated transcript (which may
      // still contain the wake word) cannot retrigger Jarvis with stale words.
      stopRecognition();
      window.setTimeout(() => actionsRef.current.beginListening(), 80);
    }, ms);
  }

  function resumeListening() {
    if (!enabledRef.current) return;
    clearWakeTimer();
    clearRestartTimer();
    setJarvisState("listening");
    setPreview(LISTENING_PROMPT);
    beginListening();
  }

  /** After speaking, stay "awake" briefly so a follow-up needs no wake word. */
  function enterFollowUp() {
    if (!enabledRef.current) return;
    clearWakeTimer();
    clearRestartTimer();
    setJarvisState("awake");
    setPreview(FOLLOWUP_PROMPT);
    beginListening();
    armWakeTimeout(FOLLOWUP_TIMEOUT_MS);
  }

  async function speakOnly(text: string) {
    lastSpokenRef.current = text;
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
  }

  async function speakAndFollowUp(text: string) {
    await speakOnly(text);
    if (enabledRef.current) enterFollowUp();
  }

  async function batteryText(): Promise<string> {
    try {
      const getBattery = (navigator as unknown as { getBattery?: () => Promise<{ level: number; charging: boolean }> }).getBattery;
      if (!getBattery) return localJarvisResponse("battery");
      const battery = await getBattery.call(navigator);
      return localJarvisResponse("battery", new Date(), {
        batteryLevel: Math.round(battery.level * 100),
        batteryCharging: battery.charging,
      });
    } catch {
      return localJarvisResponse("battery");
    }
  }

  async function execute(raw: string) {
    const commands = parseJarvisUtterance(raw);
    if (commands.length === 1 && commands[0].kind === "empty") {
      resumeListening();
      return;
    }
    if (commands.some((command) => command.kind === "local" && command.intent === "stop-listening")) {
      await speakOnly(localJarvisResponse("stop-listening"));
      stop();
      return;
    }
    if (commands.some((command) => command.kind === "local" && command.intent === "stop")) {
      await stopDeviceSpeech().catch(() => undefined);
      if (enabledRef.current) resumeListening();
      return;
    }

    const answers: string[] = [];
    const chatPrompts: string[] = [];
    let navigatedTab = false;
    for (const command of commands) {
      if (command.kind === "chat") {
        chatPrompts.push(command.prompt);
        continue;
      }
      if (command.kind === "empty") continue;
      if (command.intent === "navigate" && command.target) {
        optionsRef.current.onNavigate?.(command.target);
        if (JARVIS_TAB_TARGETS.includes(command.target)) navigatedTab = true;
        else answers.push(localJarvisResponse("navigate", new Date(), { target: command.target }));
        continue;
      }
      if (command.intent === "battery") {
        answers.push(await batteryText());
        continue;
      }
      answers.push(localJarvisResponse(command.intent, new Date(), {
        lastSpoken: lastSpokenRef.current ?? undefined,
      }));
    }

    // Switching workspace tabs unmounts the chat screen (and this hook);
    // with nothing else to say, there is nothing left to resume here.
    if (navigatedTab && !answers.length && !chatPrompts.length) return;
    if (answers.length) {
      await speakOnly(answers.join(" "));
      if (!enabledRef.current) return;
    }

    if (chatPrompts.length) {
      clearWakeTimer();
      const prompt = chatPrompts.join(". ");
      setJarvisState("thinking");
      setPreview(prompt);
      stopRecognition();
      let accepted = false;
      try {
        accepted = await optionsRef.current.onCommand(prompt);
      } catch {
        accepted = false;
      }
      if (!enabledRef.current) return;
      if (!accepted) {
        await speakAndFollowUp("Sorry, I couldn't send that. Please check your provider connection, then try again.");
      }
      // When accepted, the host calls speakReply() with the assistant's text.
      return;
    }

    if (enabledRef.current) enterFollowUp();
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
      enterFollowUp();
      return true;
    }
    await speakOnly(excerpt);
    if (enabledRef.current) enterFollowUp();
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
    supported,
    listening,
    start,
    stop,
    stopSpeaking,
    speakReply,
  };
}
