import { describe, expect, it } from "vitest";
import {
  detectWakeWord,
  isStopCommand,
  localJarvisResponse,
  parseJarvisCommand,
  spokenExcerpt,
} from "@/lib/jarvis-assistant";

describe("wake word detection", () => {
  it("detects bare and hey-jarvis wake words with the trailing command", () => {
    expect(detectWakeWord("Jarvis")).toEqual({ command: "" });
    expect(detectWakeWord("Hey Jarvis")).toEqual({ command: "" });
    expect(detectWakeWord("hey jarvis what's the time")).toEqual({ command: "what's the time" });
    expect(detectWakeWord("Okay Jarvis, write a poem about rain")).toEqual({ command: "write a poem about rain" });
    expect(detectWakeWord("jarvis: tell me a joke")).toEqual({ command: "tell me a joke" });
  });

  it("ignores transcripts that do not address Jarvis", () => {
    expect(detectWakeWord("what is the weather today")).toBeNull();
    expect(detectWakeWord("the jarvis project is open source")).not.toBeNull();
    expect(detectWakeWord("")).toBeNull();
  });
});

describe("command parsing", () => {
  it("routes everyday commands to instant local intents", () => {
    expect(parseJarvisCommand("what time is it")).toMatchObject({ kind: "local", intent: "time" });
    expect(parseJarvisCommand("what's the date today")).toMatchObject({ kind: "local", intent: "date" });
    expect(parseJarvisCommand("hello")).toMatchObject({ kind: "local", intent: "greeting" });
    expect(parseJarvisCommand("what can you do")).toMatchObject({ kind: "local", intent: "help" });
    expect(parseJarvisCommand("tell me a joke please")).toMatchObject({ kind: "local", intent: "joke" });
    expect(parseJarvisCommand("stop")).toMatchObject({ kind: "local", intent: "stop" });
  });

  it("sends everything else to the provider as chat, preserving the wording", () => {
    expect(parseJarvisCommand("Write a haiku about Dhaka in October")).toEqual({
      kind: "chat",
      prompt: "Write a haiku about Dhaka in October",
    });
    expect(parseJarvisCommand("hello there, explain quantum computing simply")).toEqual({
      kind: "chat",
      prompt: "hello there, explain quantum computing simply",
    });
  });

  it("treats blank commands as empty", () => {
    expect(parseJarvisCommand("")).toEqual({ kind: "empty" });
    expect(parseJarvisCommand("   ")).toEqual({ kind: "empty" });
  });

  it("recognizes stop phrasings", () => {
    expect(isStopCommand("stop")).toBe(true);
    expect(isStopCommand("Stop talking.")).toBe(true);
    expect(isStopCommand("never mind")).toBe(true);
    expect(isStopCommand("stop the car")).toBe(true);
    expect(isStopCommand("keep going")).toBe(false);
  });
});

describe("local responses", () => {
  const morning = new Date(2026, 0, 2, 9, 30); // Friday 2 Jan 2026, 09:30 local

  it("answers time and date without a provider call", () => {
    expect(localJarvisResponse("time", morning)).toBe("It's 9:30 AM.");
    expect(localJarvisResponse("date", morning)).toBe("Today is Friday, January 2, 2026.");
  });

  it("greets by time of day and rotates jokes deterministically", () => {
    expect(localJarvisResponse("greeting", morning)).toBe("Good morning, Sir. How can I help?");
    expect(localJarvisResponse("greeting", new Date(2026, 0, 2, 20, 0))).toBe("Good evening, Sir. How can I help?");
    expect(localJarvisResponse("joke", morning)).toBe(localJarvisResponse("joke", morning));
    expect(localJarvisResponse("joke", morning).length).toBeGreaterThan(10);
  });
});

describe("spoken excerpt", () => {
  it("strips markdown and summarizes code blocks", () => {
    const spoken = spokenExcerpt("Here is **bold** text and a [link](https://example.com).\n\n```ts\nconst x = 1;\n```\nDone.");
    expect(spoken).toBe("Here is bold text and a link. Code block omitted from speech. Done.");
  });

  it("cuts long replies at a sentence boundary", () => {
    const long = `${"First sentence here. ".repeat(10)}${"Another trailing sentence that should be cut off. ".repeat(10)}`;
    const spoken = spokenExcerpt(long, 120);
    expect(spoken.length).toBeLessThanOrEqual(120);
    expect(spoken.endsWith(".")).toBe(true);
    expect(spoken).toContain("First sentence here.");
  });
});

import {
  JARVIS_TAB_TARGETS,
  jarvisNavLabel,
  parseJarvisUtterance,
} from "../src/lib/jarvis-assistant";

describe("Jarvis round-2 improvements", () => {
  it("stops listening entirely", () => {
    expect(parseJarvisCommand("stop listening")).toEqual({ kind: "local", intent: "stop-listening", raw: "stop listening" });
    expect(parseJarvisCommand("turn off jarvis")).toMatchObject({ intent: "stop-listening" });
    expect(parseJarvisCommand("go to sleep")).toMatchObject({ intent: "stop-listening" });
  });

  it("navigates to app destinations", () => {
    expect(parseJarvisCommand("open files")).toMatchObject({ intent: "navigate", target: "files" });
    expect(parseJarvisCommand("open voice settings")).toMatchObject({ intent: "navigate", target: "voice" });
    expect(parseJarvisCommand("go to the dashboard")).toMatchObject({ intent: "navigate", target: "dashboard" });
    expect(parseJarvisCommand("show me run history")).toMatchObject({ intent: "navigate", target: "runs" });
    expect(parseJarvisCommand("open providers")).toMatchObject({ intent: "navigate", target: "provider" });
    expect(jarvisNavLabel("voice")).toBe("Voice settings");
    expect(JARVIS_TAB_TARGETS).toContain("files");
    expect(JARVIS_TAB_TARGETS).not.toContain("voice");
  });

  it("repeats, answers identity, thanks and battery", () => {
    expect(parseJarvisCommand("repeat that")).toMatchObject({ intent: "repeat" });
    expect(parseJarvisCommand("who are you")).toMatchObject({ intent: "identity" });
    expect(parseJarvisCommand("what is your name")).toMatchObject({ intent: "identity" });
    expect(parseJarvisCommand("thanks")).toMatchObject({ intent: "thanks" });
    expect(parseJarvisCommand("how is the battery")).toMatchObject({ intent: "battery" });
    expect(localJarvisResponse("repeat", new Date(), { lastSpoken: "Hello there." })).toBe("Hello there.");
    expect(localJarvisResponse("repeat", new Date())).toContain("haven't said anything");
    expect(localJarvisResponse("battery", new Date(), { batteryLevel: 82, batteryCharging: true })).toBe("Battery is at 82% and charging.");
    expect(localJarvisResponse("navigate", new Date(), { target: "files" })).toBe("Opening Files.");
  });

  it("splits multi-command utterances", () => {
    const chained = parseJarvisUtterance("what time is it and then tell me a joke");
    expect(chained).toHaveLength(2);
    expect(chained[0]).toMatchObject({ intent: "time" });
    expect(chained[1]).toMatchObject({ intent: "joke" });

    const semicolon = parseJarvisUtterance("open voice settings; what is the date");
    expect(semicolon).toHaveLength(2);
    expect(semicolon[0]).toMatchObject({ intent: "navigate", target: "voice" });
    expect(semicolon[1]).toMatchObject({ intent: "date" });
  });

  it("keeps chat sentences containing 'and' intact", () => {
    const commands = parseJarvisUtterance("explain cats and dogs to me");
    expect(commands).toHaveLength(1);
    expect(commands[0]).toMatchObject({ kind: "chat", prompt: "explain cats and dogs to me" });
  });
});
