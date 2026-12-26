import type { ProjectDTO, SessionDTO } from "./types";
import type { SuggestionUsage } from "./suggestion-usage";
import { EMPTY_SUGGESTION_USAGE } from "./suggestion-usage";

export type SuggestionSource = "recent" | "project" | "session" | "default";

export type ChatSuggestion = {
  label: string;
  prompt: string;
  source: SuggestionSource;
};

export const DEFAULT_SUGGESTIONS: readonly ChatSuggestion[] = [
  {
    label: "Audit approval flow",
    prompt: "Audit src/domain/approval.ts and the tool registry. Explain any state-transition risks, then propose a focused fix if one is needed.",
    source: "default",
  },
  {
    label: "Harden provider URLs",
    prompt: "Inspect src/providers/messages.ts. Check endpoint normalization and credential handling, make a narrowly scoped improvement, and run the available checks.",
    source: "default",
  },
  {
    label: "Review Android manifest",
    prompt: "Review the Android manifest and MainActivity for security and lifecycle concerns. Ground your findings in the actual files; do not claim to run an emulator.",
    source: "default",
  },
];

function shorten(text: string, max: number): string {
  const collapsed = text.replace(/\s+/g, " ").trim();
  if (collapsed.length <= max) return collapsed;
  return `${collapsed.slice(0, max - 1).trimEnd()}…`;
}

function newestByAt<T extends { at: string }>(entries: readonly T[]): T | undefined {
  let newest: T | undefined;
  for (const entry of entries) {
    if (!newest || entry.at > newest.at) newest = entry;
  }
  return newest;
}

function intentVerb(text: string): string {
  const lower = text.toLowerCase();
  if (/\btest(s|ing)?\b/.test(lower)) return "Add tests for";
  if (/\b(audit|review|security)\b/.test(lower)) return "Audit";
  if (/\b(fix|bugs?|error)\b/.test(lower)) return "Fix issues in";
  if (/\brefactor\b/.test(lower)) return "Refactor";
  if (/\b(docs?|readme)\b/.test(lower)) return "Update docs in";
  return "Review";
}

function dedupeKey(suggestion: ChatSuggestion): string {
  return `${suggestion.label.trim().toLowerCase()}\n${suggestion.prompt.trim().toLowerCase()}`;
}

export function buildChatSuggestions(input: {
  project?: ProjectDTO;
  session: SessionDTO;
  usage?: SuggestionUsage;
}): ChatSuggestion[] {
  const { project, session } = input;
  const usage = input.usage ?? EMPTY_SUGGESTION_USAGE;
  const projectId = project?.id ?? "";

  const projectClicks = usage.clicks.filter((entry) => entry.projectId === projectId);
  const projectPrompts = usage.prompts.filter((entry) => entry.projectId === projectId);

  const candidates: ChatSuggestion[] = [];

  const newestClick = newestByAt(projectClicks);
  const newestPrompt = newestByAt(projectPrompts);
  if (newestClick && (!newestPrompt || newestClick.at >= newestPrompt.at)) {
    candidates.push({
      label: `Again: ${shorten(newestClick.label, 40)}`,
      prompt: newestClick.prompt,
      source: "recent",
    });
  } else if (newestPrompt) {
    candidates.push({
      label: `Again: ${shorten(newestPrompt.text, 40)}`,
      prompt: newestPrompt.text,
      source: "recent",
    });
  }

  const recentText = [
    ...projectClicks.map((entry) => `${entry.label} ${entry.prompt}`),
    ...projectPrompts.map((entry) => entry.text),
  ].join(" ");

  const focusFile = project
    ? [...project.files].sort(
        (a, b) => b.updatedAt.localeCompare(a.updatedAt) || a.path.localeCompare(b.path),
      )[0]
    : undefined;
  if (project && focusFile) {
    const verb = intentVerb(recentText);
    candidates.push({
      label: `${verb} ${focusFile.path}`,
      prompt: `${verb} ${focusFile.path} in project "${project.name}". Ground the work in the actual file and project files; explain concrete findings or changes.`,
      source: "project",
    });
  }

  const description = project?.description.trim() ?? "";
  if (project && description) {
    candidates.push({
      label: `Plan next step for ${project.name}`,
      prompt: `Use this project description for "${project.name}": "${description.slice(0, 160)}". Propose the next focused task and list the files to inspect first.`,
      source: "project",
    });
  }

  const sessionTitle = session.title.trim();
  if (sessionTitle && sessionTitle.toLowerCase() !== "new session") {
    candidates.push({
      label: `Continue ${shorten(sessionTitle, 40)}`,
      prompt: project
        ? `Continue the work from session "${sessionTitle}" in project "${project.name}". Summarize what remains and propose the next concrete step.`
        : `Continue the work from session "${sessionTitle}". Summarize what remains and propose the next concrete step.`,
      source: "session",
    });
  }

  const seen = new Set<string>();
  const results: ChatSuggestion[] = [];
  for (const candidate of [...candidates, ...DEFAULT_SUGGESTIONS]) {
    const key = dedupeKey(candidate);
    if (seen.has(key)) continue;
    seen.add(key);
    results.push(candidate);
    if (results.length === 3) break;
  }
  return results;
}
