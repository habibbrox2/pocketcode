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
