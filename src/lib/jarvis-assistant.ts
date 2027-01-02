/**
 * Jarvis wake-word assistant — core logic.
 *
 * Pattern inspired by open-source Jarvis-style assistants researched on
 * GitHub (see docs/JARVIS.md):
 * - codeWithNitish01/OpenUltron (Apache-2.0): wake word -> speech-to-text ->
 *   LLM -> text-to-speech, with confirmation before actions.
 * - AnaaySampat/jarvis (MIT, Android): "Hey Jarvis" wake word, everyday
 *   commands that run instantly on-device without an AI call, multi-step
 *   handling, and a STOP that cancels speech/requests immediately.
 *
 * This is an original implementation for PocketCode built on the app's
 * existing speech hooks and provider chat — no code was copied from those
 * (standalone Python/Rust/Tauri/Kotlin) applications.
 */

export const JARVIS_WAKE_WORD = "jarvis";

/** Intents that run instantly on-device, without a provider call. */
export type JarvisIntent = "stop" | "time" | "date" | "greeting" | "help" | "joke";

export type JarvisCommand =
  | { kind: "local"; intent: JarvisIntent; raw: string }
  | { kind: "chat"; prompt: string }
  | { kind: "empty" };

const WAKE_PATTERN = /\b(?:hey\s+|ok\s+|okay\s+)?jarvis\b/i;

/**
 * Find the wake word in a transcript. Returns the command spoken after it
 * (possibly empty when only the wake word was said), or null when the
 * transcript does not address Jarvis.
 */
export function detectWakeWord(transcript: string): { command: string } | null {
  const match = WAKE_PATTERN.exec(transcript);
  if (!match || match.index === undefined) return null;
  const command = transcript
    .slice(match.index + match[0].length)
    .replace(/^[\s,:.!?;-]+/, "")
    .trim();
  return { command };
}

/** True when the text is exactly a stop/cancel instruction for Jarvis. */
export function isStopCommand(text: string): boolean {
  const normalized = text.toLowerCase().replace(/[.!?]+$/, "").trim();
  return /^(stop|cancel|quiet|shut up|never ?mind|that'?s enough|stop talking|be quiet)\b/.test(normalized);
}

/**
 * Classify a post-wake-word command. Everyday questions (time, date,
 * greeting, help, joke, stop) are answered locally and instantly;
 * everything else goes to the configured provider as a chat prompt.
 */
export function parseJarvisCommand(input: string): JarvisCommand {
  const raw = input.trim();
  if (!raw) return { kind: "empty" };
  const text = raw.toLowerCase();

  if (isStopCommand(text)) return { kind: "local", intent: "stop", raw };
  if (/\bwhat time\b|\bthe time\b|\bcurrent time\b|\btime is it\b/.test(text)) {
    return { kind: "local", intent: "time", raw };
  }
  if (/\bwhat'?s the date\b|\bwhat is the date\b|\bthe date\b|\bwhat day\b|\bwhat'?s today\b/.test(text)) {
    return { kind: "local", intent: "date", raw };
  }
  if (/\bwhat can you do\b|\byour (commands|abilities|features)\b/.test(text)) {
    return { kind: "local", intent: "help", raw };
  }
  if (/\bjoke\b/.test(text)) return { kind: "local", intent: "joke", raw };
  if (text.split(/\s+/).length <= 4 && /^(hi|hello|hey|good (morning|afternoon|evening))\b/.test(text)) {
    return { kind: "local", intent: "greeting", raw };
  }
  return { kind: "chat", prompt: raw };
}

const JOKES = [
  "Why did the smartphone go to therapy? It had too many unresolved notifications.",
  "I told my computer I needed a break. Now it will not stop sending me Kit Kat ads.",
  "Why do programmers prefer dark mode? Because light attracts bugs.",
  "What is a robot's favourite snack? Microchips.",
  "Why did the neural network go to art school? It wanted to learn how to draw conclusions.",
];

function dayOfYear(date: Date): number {
  const start = new Date(date.getFullYear(), 0, 0);
  return Math.floor((date.getTime() - start.getTime()) / 86_400_000);
}

/** Spoken answer for a local intent, computed on-device. */
export function localJarvisResponse(intent: JarvisIntent, now = new Date()): string {
  switch (intent) {
    case "time":
      return `It's ${now.toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit" })}.`;
    case "date":
      return `Today is ${now.toLocaleDateString("en-US", { weekday: "long", month: "long", day: "numeric", year: "numeric" })}.`;
    case "greeting": {
      const hour = now.getHours();
      const part = hour < 12 ? "Good morning" : hour < 18 ? "Good afternoon" : "Good evening";
      return `${part}, Sir. How can I help?`;
    }
    case "help":
      return "Say Hey Jarvis, then ask me anything. I can also tell you the time or the date, tell a joke, or stop whenever you say stop.";
    case "joke":
      return JOKES[dayOfYear(now) % JOKES.length];
    case "stop":
      return "Stopped.";
  }
}

/**
 * Turn an assistant markdown reply into a short speakable excerpt:
 * code blocks are summarized, links keep their text, markdown symbols are
 * dropped, and the result is cut at a sentence boundary within maxChars.
 */
export function spokenExcerpt(content: string, maxChars = 700): string {
  const cleaned = content
    .replace(/```[\s\S]*?```/g, " Code block omitted from speech. ")
    .replace(/`([^`]*)`/g, "$1")
    .replace(/!\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/(\*\*|__)(.*?)\1/g, "$2")
    .replace(/(\*|_)(.*?)\1/g, "$2")
    .replace(/^#{1,6}\s+/gm, "")
    .replace(/^>\s?/gm, "")
    .replace(/~~(.*?)~~/g, "$1")
    .replace(/https?:\/\/\S+/g, "link")
    .replace(/\s+/g, " ")
    .trim();
  if (cleaned.length <= maxChars) return cleaned;
  const cut = cleaned.slice(0, maxChars);
  const lastSentence = Math.max(cut.lastIndexOf(". "), cut.lastIndexOf("! "), cut.lastIndexOf("? "));
  if (lastSentence >= maxChars * 0.4) return cut.slice(0, lastSentence + 1).trim();
  const lastSpace = cut.lastIndexOf(" ");
  return cut.slice(0, lastSpace > 0 ? lastSpace : maxChars).trim();
}
