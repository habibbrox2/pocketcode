import { readDeviceValue, writeDeviceValue } from "./device-storage";
import { requestDeviceBackupSync } from "./device-backup";

export type RecentPromptUsage = { text: string; projectId: string; at: string };
export type RecentClickUsage = { label: string; prompt: string; projectId: string; at: string };
export type SuggestionUsage = { prompts: RecentPromptUsage[]; clicks: RecentClickUsage[] };

export const SUGGESTION_USAGE_KEY = "pocketcode:suggestion-usage-v1";
export const EMPTY_SUGGESTION_USAGE: SuggestionUsage = { prompts: [], clicks: [] };

const MAX_ENTRIES = 8;
const MAX_PROMPT_LENGTH = 600;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function compareByAtDesc(a: { at: string }, b: { at: string }): number {
  if (a.at === b.at) return 0;
  return a.at > b.at ? -1 : 1;
}

function cleanPromptText(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const text = value.trim();
  return text.length >= 1 && text.length <= MAX_PROMPT_LENGTH ? text : null;
}

function sanitizePrompts(raw: unknown): RecentPromptUsage[] {
  if (!Array.isArray(raw)) return [];
  const entries: RecentPromptUsage[] = [];
  for (const item of raw) {
    if (!isRecord(item)) continue;
    const text = cleanPromptText(item.text);
    if (text === null || typeof item.projectId !== "string" || typeof item.at !== "string") continue;
    entries.push({ text, projectId: item.projectId.trim(), at: item.at.trim() });
  }
  entries.sort(compareByAtDesc);
  const seen = new Set<string>();
  const result: RecentPromptUsage[] = [];
  for (const entry of entries) {
    const key = `${entry.projectId}\n${entry.text}`;
    if (seen.has(key)) continue;
    seen.add(key);
    result.push(entry);
    if (result.length >= MAX_ENTRIES) break;
  }
  return result;
}

function sanitizeClicks(raw: unknown): RecentClickUsage[] {
  if (!Array.isArray(raw)) return [];
  const entries: RecentClickUsage[] = [];
  for (const item of raw) {
    if (!isRecord(item)) continue;
    if (typeof item.label !== "string" || typeof item.prompt !== "string") continue;
    if (typeof item.projectId !== "string" || typeof item.at !== "string") continue;
    const label = item.label.trim();
    const prompt = item.prompt.trim();
    if (!label || !prompt) continue;
    entries.push({ label, prompt, projectId: item.projectId.trim(), at: item.at.trim() });
  }
  entries.sort(compareByAtDesc);
  const seen = new Set<string>();
  const result: RecentClickUsage[] = [];
  for (const entry of entries) {
    const key = `${entry.projectId}\n${entry.prompt}`;
    if (seen.has(key)) continue;
    seen.add(key);
    result.push(entry);
    if (result.length >= MAX_ENTRIES) break;
  }
  return result;
}

export function sanitizeSuggestionUsage(raw: unknown): SuggestionUsage {
  if (!isRecord(raw)) return { prompts: [], clicks: [] };
  return {
    prompts: sanitizePrompts(raw.prompts),
    clicks: sanitizeClicks(raw.clicks),
  };
}

export function mergeSuggestionUsage(base: SuggestionUsage, overlay: SuggestionUsage): SuggestionUsage {
  return sanitizeSuggestionUsage({
    prompts: [...overlay.prompts, ...base.prompts],
    clicks: [...overlay.clicks, ...base.clicks],
  });
}

export function addPromptUsage(current: SuggestionUsage, entry: RecentPromptUsage): SuggestionUsage {
  const text = typeof entry.text === "string" ? entry.text.trim() : "";
  if (text.length === 0 || text.length > MAX_PROMPT_LENGTH) return current;
  const remaining = current.prompts.filter(
    (item) => !(item.projectId === entry.projectId && item.text.trim() === text),
  );
  return {
    prompts: [{ ...entry, text }, ...remaining].slice(0, MAX_ENTRIES),
    clicks: [...current.clicks],
  };
}

export function addClickUsage(current: SuggestionUsage, entry: RecentClickUsage): SuggestionUsage {
  const label = typeof entry.label === "string" ? entry.label.trim() : "";
  const prompt = typeof entry.prompt === "string" ? entry.prompt.trim() : "";
  if (!label || !prompt) return current;
  const remaining = current.clicks.filter(
    (item) => !(item.projectId === entry.projectId && item.prompt.trim() === prompt),
  );
  return {
    prompts: [...current.prompts],
    clicks: [{ ...entry, label, prompt }, ...remaining].slice(0, MAX_ENTRIES),
  };
}

export async function loadSuggestionUsage(): Promise<SuggestionUsage> {
  try {
    const raw = await readDeviceValue(SUGGESTION_USAGE_KEY);
    if (!raw) return { prompts: [], clicks: [] };
    return sanitizeSuggestionUsage(JSON.parse(raw));
  } catch {
    return { prompts: [], clicks: [] };
  }
}

export async function saveSuggestionUsage(usage: SuggestionUsage): Promise<void> {
  try {
    await writeDeviceValue(SUGGESTION_USAGE_KEY, JSON.stringify(usage));
    void requestDeviceBackupSync();
  } catch {
    // Persistence is best-effort when storage is unavailable.
  }
}
