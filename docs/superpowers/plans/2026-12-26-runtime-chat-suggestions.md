# Runtime Chat & Contextual Suggestions Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Make the runtime app always open on Chat and make empty-chat suggestions adapt to the current session/project context and device-saved recent usage, falling back to the existing three defaults.

**Architecture:** Remove last-tab/default-tab startup behavior in the workspace and server preferences. Add a small platform device-storage adapter (`Capacitor Preferences` on native, `localStorage` on web) and a suggestion-usage reducer. Generate suggestions deterministically in a pure module and render them in `ChatView`.

**Tech Stack:** Next.js 16, React 19, TypeScript 5.9, `@capacitor/preferences`, Vitest.

**Spec:** `docs/superpowers/specs/2026-12-26-runtime-default-chat-suggestions-device-backup-design.md`

## Global Constraints

- The app always opens the Chat tab; do not restore a previously stored tab or honor `defaultTab`. Session restoration (`sessionId`), `selectedPath`, and `?setup=1` remain.
- Remove `defaultTab` from `AppPreferences` and Kotlin default preferences; remove the "Default tab" control from App settings. Legacy stored keys are ignored.
- Suggestions render only in the empty chat state and always return exactly 3 deduplicated items. Fall back to the current three default suggestions verbatim when no context/usage candidate is usable.
- No network requests or model calls for suggestions.
- Suggestion usage is stored on-device under key `pocketcode:suggestion-usage-v1`: at most 8 prompts and 8 clicks, prompts trimmed and kept only at 1–600 chars, attachments never stored.
- Device storage uses `@capacitor/preferences` on native and `window.localStorage` on web, with silent persistence failures.
- Do not stage, commit, push, or alter Git history unless explicitly requested. Preserve existing uncommitted files (`tsconfig.tsbuildinfo`, `PR_BODY.md`, `TODO-fixes.md`, `next-env.d.ts`).
- PowerShell 5.1 baseline: run commands separately, never use `&&`/`||`, and check `$LASTEXITCODE` after native executables.

## Review Focus

1. A returning user whose stored workspace `tab` or server `defaultTab` is `files`/`runs`/`projects` still lands on Chat on every launch.
2. An empty project (no files, no description) with a `"New session"` and no recent usage renders exactly the three default suggestions.
3. Usage from another project is ignored; prompts over 600 chars, blank entries, and duplicates are never stored.
4. The suggestion list never exceeds 3, never duplicates a label+prompt pair, and records clicks/submissions without blocking sending if storage fails.
5. Async loading of chat selection/usage does not break workspace boot or overwrite server-derived provider/model/context/session selection.

---

### Task 1: Always open Chat and remove default-tab preference

**Files:**
- Modify: `src/lib/app-preferences.ts`
- Modify: `src/lib/client-preferences.ts`
- Modify: `src/components/workspace.tsx`
- Modify: `src/components/settings-screens.tsx`
- Modify: `android/app/src/main/java/app/pocketharness/claude/local/LocalStore.kt`
- Test: `__tests__/app-preferences.test.ts`

**Interfaces:**
- Consumes: existing `AppPreferences`, `WorkspacePreferences`.
- Produces: `AppPreferences` without `defaultTab`; `WorkspacePreferences` without `tab`; workspace launch tab fixed to `"chat"`.

- [ ] **Step 1: Write the failing test**

Create `__tests__/app-preferences.test.ts`:

```ts
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { DEFAULT_APP_PREFERENCES, sanitizePreferences } from "@/lib/app-preferences";

describe("app preferences", () => {
  it("has no default tab preference", () => {
    expect("defaultTab" in DEFAULT_APP_PREFERENCES).toBe(false);
  });

  it("ignores legacy defaultTab values during sanitization", () => {
    const next = sanitizePreferences({ defaultTab: "files", haptics: false }, DEFAULT_APP_PREFERENCES);
    expect("defaultTab" in next).toBe(false);
    expect(next.haptics).toBe(false);
  });

  it("does not restore stored or default tabs on workspace startup", () => {
    const workspace = readFileSync("src/components/workspace.tsx", "utf8");
    expect(workspace).not.toMatch(/preferences\.tab|defaultTab|hasStoredTab/);
    const settings = readFileSync("src/components/settings-screens.tsx", "utf8");
    expect(settings).not.toContain("Default tab");
  });
});
```

- [ ] **Step 2: Run the test to verify it fails**

Run from repo root in PowerShell: `npx vitest run __tests__/app-preferences.test.ts`
Expected: FAIL because `DEFAULT_APP_PREFERENCES` still contains `defaultTab`.

- [ ] **Step 3: Implement the removal**

In `src/lib/app-preferences.ts`, remove `defaultTab` from the `AppPreferences` type, `DEFAULT_APP_PREFERENCES`, and the `sanitizePreferences` line that assigns it.

In `src/lib/client-preferences.ts`, remove `tab?: "chat" | "files" | "runs" | "settings"` from `WorkspacePreferences`.

In `src/components/workspace.tsx`:
- Initialize `tab` as `"chat"` and never call `setTab` from stored workspace preferences.
- Remove `if (preferences.tab) { ... setTab(preferences.tab); }`.
- Replace the `appliedDefaultTab` startup effect with a one-time `appliedStartup` ref that only applies app-lock behavior: `if (Capacitor.isNativePlatform() && data.preferences.appLock) setLocked(true);`. Do not inspect `data.preferences.defaultTab`.
- In the persistence effect, call `writeWorkspacePreferences({ sessionId: session.id, selectedPath: selectedPath ?? undefined })` without `tab`.

In `src/components/settings-screens.tsx`:
- Remove the `<label className="native-select-row"><span>Default tab</span>...` block from `AppScreen`.
- Update the App link description to `"Haptics, full screen, and app lock"`.

In `android/app/src/main/java/app/pocketharness/claude/local/LocalStore.kt`, remove `put("defaultTab", "chat")` from `defaultPreferences` and remove `"defaultTab"` from the list in `updatePreferences`.

- [ ] **Step 4: Run tests and typecheck**

Run: `npx vitest run __tests__/app-preferences.test.ts`
Expected: PASS.
Run: `npm run typecheck`
Expected: exit code 0, no errors.

- [ ] **Step 5: Record changes without committing**

Report the files changed. Do not stage or commit.

---

### Task 2: Device storage helper, suggestion usage store, and async chat selection

**Files:**
- Create: `src/lib/device-storage.ts`
- Create: `src/lib/suggestion-usage.ts`
- Modify: `src/lib/chat-selection.ts`
- Modify: `src/components/workspace.tsx`
- Test: `__tests__/suggestion-usage.test.ts`
- Test: `__tests__/chat-selection.test.ts`

**Interfaces:**
- Consumes: `@capacitor/core` (`Capacitor.isNativePlatform()`), `@capacitor/preferences` (`Preferences.get/set/remove`), existing `ChatSelection`/`DEFAULT_CHAT_SELECTION` types.
- Produces:
  - `device-storage.ts`: `readDeviceValue(key: string): Promise<string | null>`, `writeDeviceValue(key: string, value: string): Promise<void>`, `removeDeviceValue(key: string): Promise<void>`.
  - `suggestion-usage.ts`:
    - `type RecentPromptUsage = { text: string; projectId: string; at: string }`
    - `type RecentClickUsage = { label: string; prompt: string; projectId: string; at: string }`
    - `type SuggestionUsage = { prompts: RecentPromptUsage[]; clicks: RecentClickUsage[] }`
    - `const SUGGESTION_USAGE_KEY = "pocketcode:suggestion-usage-v1"`
    - `const EMPTY_SUGGESTION_USAGE: SuggestionUsage`
    - `sanitizeSuggestionUsage(raw: unknown): SuggestionUsage`
    - `addPromptUsage(current: SuggestionUsage, entry: RecentPromptUsage): SuggestionUsage`
    - `addClickUsage(current: SuggestionUsage, entry: RecentClickUsage): SuggestionUsage`
    - `loadSuggestionUsage(): Promise<SuggestionUsage>`
    - `saveSuggestionUsage(usage: SuggestionUsage): Promise<void>`
  - `chat-selection.ts`: `loadChatSelection(): Promise<ChatSelection>`, `saveChatSelection(selection: ChatSelection): Promise<void>` (same storage key `pocketcode:chat-selection`, same sanitization fields as before).

- [ ] **Step 1: Write the failing tests**

Create `__tests__/suggestion-usage.test.ts`:

```ts
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  EMPTY_SUGGESTION_USAGE,
  addClickUsage,
  addPromptUsage,
  loadSuggestionUsage,
  sanitizeSuggestionUsage,
  saveSuggestionUsage,
} from "@/lib/suggestion-usage";

afterEach(() => {
  vi.unstubAllGlobals();
  vi.resetModules();
});

describe("suggestion usage", () => {
  it("trims, caps at 8, and drops invalid or blank entries", () => {
    const prompts = Array.from({ length: 12 }, (_, index) => ({
      text: `  task ${index}  `,
      projectId: "p1",
      at: `2026-01-01T00:00:${String(index).padStart(2, "0")}.000Z`,
    }));
    const raw = { prompts: [{ text: "x".repeat(601), projectId: "p1", at: "t" }, ...prompts], clicks: [] };
    const clean = sanitizeSuggestionUsage(raw);
    expect(clean.prompts).toHaveLength(8);
    expect(clean.prompts[0].text).toBe("task 11");
    expect(clean.prompts.every((item) => item.text.length <= 600)).toBe(true);
  });

  it("prepends and dedupes prompts per project", () => {
    const first = addPromptUsage(EMPTY_SUGGESTION_USAGE, { text: " Review README ", projectId: "p1", at: "t1" });
    const second = addPromptUsage(first, { text: "Review README", projectId: "p1", at: "t2" });
    expect(second.prompts).toHaveLength(1);
    expect(second.prompts[0].at).toBe("t2");
    const otherProject = addPromptUsage(second, { text: "Review README", projectId: "p2", at: "t3" });
    expect(otherProject.prompts).toHaveLength(2);
  });

  it("ignores blank and over-600-character prompts", () => {
    expect(addPromptUsage(EMPTY_SUGGESTION_USAGE, { text: "   ", projectId: "p1", at: "t" }).prompts).toHaveLength(0);
    expect(addPromptUsage(EMPTY_SUGGESTION_USAGE, { text: "x".repeat(601), projectId: "p1", at: "t" }).prompts).toHaveLength(0);
  });

  it("prepends and dedupes clicked suggestions by project and prompt", () => {
    const first = addClickUsage(EMPTY_SUGGESTION_USAGE, { label: "Review", prompt: "Read a.ts", projectId: "p1", at: "t1" });
    const second = addClickUsage(first, { label: "Review", prompt: "Read a.ts", projectId: "p1", at: "t2" });
    expect(second.clicks).toHaveLength(1);
    expect(second.clicks[0].at).toBe("t2");
  });

  it("round-trips through browser localStorage", async () => {
    const store = new Map<string, string>();
    vi.stubGlobal("window", {
      localStorage: {
        getItem: (key: string) => store.get(key) ?? null,
        setItem: (key: string, value: string) => store.set(key, value),
        removeItem: (key: string) => store.delete(key),
      },
    });
    const usage = addPromptUsage(EMPTY_SUGGESTION_USAGE, { text: "Audit src/a.ts", projectId: "p1", at: "t1" });
    await saveSuggestionUsage(usage);
    const loaded = await loadSuggestionUsage();
    expect(loaded.prompts[0].text).toBe("Audit src/a.ts");
  });
});
```

- [ ] **Step 2: Run the tests to verify they fail**

Run: `npx vitest run __tests__/suggestion-usage.test.ts`
Expected: FAIL because `src/lib/suggestion-usage.ts` does not exist.

- [ ] **Step 3: Implement the modules**

Create `src/lib/device-storage.ts`:

```ts
import { Capacitor } from "@capacitor/core";
import { Preferences } from "@capacitor/preferences";

function hasBrowserStorage(): boolean {
  return typeof window !== "undefined" && Boolean(window.localStorage);
}

export async function readDeviceValue(key: string): Promise<string | null> {
  try {
    if (Capacitor.isNativePlatform()) return (await Preferences.get({ key })).value;
    return hasBrowserStorage() ? window.localStorage.getItem(key) : null;
  } catch {
    return null;
  }
}

export async function writeDeviceValue(key: string, value: string): Promise<void> {
  try {
    if (Capacitor.isNativePlatform()) await Preferences.set({ key, value });
    else if (hasBrowserStorage()) window.localStorage.setItem(key, value);
  } catch {
    // Persistence is best-effort when storage is unavailable.
  }
}

export async function removeDeviceValue(key: string): Promise<void> {
  try {
    if (Capacitor.isNativePlatform()) await Preferences.remove({ key });
    else if (hasBrowserStorage()) window.localStorage.removeItem(key);
  } catch {
    // Persistence is best-effort when storage is unavailable.
  }
}
```

Create `src/lib/suggestion-usage.ts` with the exported types/constants above. Implement:
- `sanitizeSuggestionUsage(raw)`: accept only object; `prompts`/`clicks` arrays; map valid entries, trim strings, drop blanks, drop prompt entries whose text length is not 1–600, sort by `at` descending (stable for ties), dedupe by `${projectId}\n${text}` for prompts and `${projectId}\n${prompt}` for clicks (keep the first/newest), then slice to 8 each.
- Also create `__tests__/chat-selection.test.ts`: round-trip `saveChatSelection`/`loadChatSelection` through stubbed `window.localStorage`; invalid JSON returns `DEFAULT_CHAT_SELECTION`; a stored selection preserves `providerId`, `model`, `mode` (`"reasoning"` only), `contextId`, `sessionId`.
- Also in `__tests__/suggestion-usage.test.ts`, add a test that `saveSuggestionUsage` resolves without throwing when `localStorage.setItem` throws.
- `addPromptUsage(current, entry)`: trim `entry.text`; ignore if length is 0 or > 600; remove existing entry with same `projectId` and trimmed text; prepend `{ ...entry, text: trimmed }`; slice prompts to 8.
- `addClickUsage(current, entry)`: trim `label` and `prompt`; ignore if either is blank; remove existing click with same `projectId` and `prompt`; prepend cleaned entry; slice clicks to 8.
- `loadSuggestionUsage()`: `JSON.parse` of `readDeviceValue(SUGGESTION_USAGE_KEY)` through `sanitizeSuggestionUsage`; on any failure return `{ prompts: [], clicks: [] }`.
- `saveSuggestionUsage(usage)`: `writeDeviceValue(SUGGESTION_USAGE_KEY, JSON.stringify(usage))`.

Update `src/lib/chat-selection.ts`:
- Replace `window.localStorage` reads/writes with `readDeviceValue`/`writeDeviceValue` from `./device-storage`.
- Export `async function loadChatSelection(): Promise<ChatSelection>` using the same default/field validation on the parsed JSON; return `{ ...DEFAULT_CHAT_SELECTION }` on parse failure.
- Export `async function saveChatSelection(selection: ChatSelection): Promise<void>`.

Update `src/components/workspace.tsx`:
- Import `DEFAULT_CHAT_SELECTION` and async `loadChatSelection`.
- Initialize `chatSelection` state with `{ ...DEFAULT_CHAT_SELECTION }`.
- In the startup `useEffect` `Promise.all([...])`, include `loadChatSelection()` and call `setChatSelection(loadedSelection)` before `load(preferences.sessionId)`.
- In the effect that persists chat selection, call `void saveChatSelection(chatSelection)`.

- [ ] **Step 4: Run tests and typecheck**

Run: `npx vitest run __tests__/suggestion-usage.test.ts __tests__/chat-selection.test.ts`
Expected: PASS.
Run: `npm run typecheck`
Expected: exit code 0.

- [ ] **Step 5: Record changes without committing**

Report files changed. Do not commit.

---

### Task 3: Contextual suggestions generator and Chat UI integration

**Files:**
- Create: `src/lib/chat-suggestions.ts`
- Modify: `src/components/chat-view.tsx`
- Test: `__tests__/chat-suggestions.test.ts`

**Interfaces:**
- Consumes: `ProjectDTO`, `SessionDTO` from `@/lib/types`; `SuggestionUsage`, `EMPTY_SUGGESTION_USAGE`, `loadSuggestionUsage`, `saveSuggestionUsage`, `addPromptUsage`, `addClickUsage` from `@/lib/suggestion-usage`.
- Produces:
  - `type SuggestionSource = "recent" | "project" | "session" | "default"`
  - `type ChatSuggestion = { label: string; prompt: string; source: SuggestionSource }`
  - `const DEFAULT_SUGGESTIONS: readonly ChatSuggestion[]` (the current three suggestions from `chat-view.tsx`, with `source: "default"`)
  - `buildChatSuggestions(input: { project: ProjectDTO; session: SessionDTO; usage?: SuggestionUsage }): ChatSuggestion[]`

**Exact rules:**
- `shorten(text, max)`: collapse whitespace, trim, return text unchanged if length <= max, else `text.slice(0, max - 1).trimEnd() + "…"`.
- Project-scoped recent entries: filter `usage.clicks` and `usage.prompts` to `projectId === project.id`. The newest single entry by ISO `at` (prefer click on tie):
  - Click candidate: label `Again: ${shorten(click.label, 40)}`, prompt `click.prompt`.
  - Prompt candidate: label `Again: ${shorten(prompt.text, 40)}`, prompt `prompt.text`.
- Keyword intent from all project-scoped recent entries' text joined lowercase (search in this order):
  - `/\btest(s|ing)?\b/` → `"Add tests for"`
  - `/\b(audit|review|security)\b/` → `"Audit"`
  - `/\b(fix|bugs?|error)\b/` → `"Fix issues in"`
  - `/\brefactor\b/` → `"Refactor"`
  - `/\b(docs?|readme)\b/` → `"Update docs in"`
  - otherwise → `"Review"`
- Focus file: `[...project.files].sort((a, b) => b.updatedAt.localeCompare(a.updatedAt) || a.path.localeCompare(b.path))[0]`.
- Project focus candidate when focus file exists:
  - label `${verb} ${focusFile.path}`
  - prompt `${verb} ${focusFile.path} in project "${project.name}". Ground the work in the actual file and project files; explain concrete findings or changes.`
- Project description candidate when `project.description.trim()` is non-empty:
  - label `Plan next step for ${project.name}`
  - prompt `Use this project description for "${project.name}": "${project.description.trim().slice(0, 160)}". Propose the next focused task and list the files to inspect first.`
- Session candidate when `session.title.trim()` is non-empty and lowercased is not `"new session"`:
  - label `Continue ${shorten(session.title, 40)}`
  - prompt `Continue the work from session "${session.title.trim()}" in project "${project.name}". Summarize what remains and propose the next concrete step.`
- Candidate order: recent, project focus, project description, session, then `DEFAULT_SUGGESTIONS` in order.
- Deduplicate by `${label.trim().toLowerCase()}\n${prompt.trim().toLowerCase()}` and return the first 3. `DEFAULT_SUGGESTIONS` guarantees 3 items.

- [ ] **Step 1: Write the failing tests**

Create `__tests__/chat-suggestions.test.ts`. Include helpers:

```ts
import { describe, expect, it } from "vitest";
import { DEFAULT_SUGGESTIONS, buildChatSuggestions } from "@/lib/chat-suggestions";
import { EMPTY_SUGGESTION_USAGE } from "@/lib/suggestion-usage";
import type { ProjectDTO, SessionDTO } from "@/lib/types";

const project: ProjectDTO = {
  id: "p1", name: "Demo", slug: "demo", rootPath: "/workspace/demo",
  description: "", isPinned: false, files: [],
};
const session: SessionDTO = {
  id: "s1", projectId: "p1", providerId: null, title: "New session", model: "",
  systemPrompt: "", maxSteps: 8, status: "idle", createdAt: "t", updatedAt: "t",
};
```

Add these tests:
- `returns the three defaults for an empty project/session with no usage`: expect labels/prompts equal `DEFAULT_SUGGESTIONS` and `source` = `"default"`.
- `uses the most recently updated project file as the focus` (two files with different `updatedAt`, oldest listed first in the array; expect label `Review src/new.ts` and prompt containing the path and `Demo`).
- `breaks focus-file ties by path ascending`.
- `adds a description-based next-step suggestion`.
- `adds a session continuation suggestion only for meaningful titles` (title `"Refactor auth flow"` yields `Continue Refactor auth flow`; `"New session"` does not).
- `uses recent clicks and prompts only from the current project and puts the newest first` (click in `p2` ignored; click in `p1` yields `Again: ...`; matching prompt in `p1` with later `at` wins; label shortened to 40 chars + `…` when long).
- `applies keyword intents from recent usage to the focus-file suggestion` (recent prompt `"add unit tests"` yields label `Add tests for src/app.ts`; `"fix the bug"` yields `Fix issues in src/app.ts`).
- `always returns 3 unique suggestions` (project + description + recent + session all present; expect length 3 and unique label+prompt).

- [ ] **Step 2: Run the tests to verify they fail**

Run: `npx vitest run __tests__/chat-suggestions.test.ts`
Expected: FAIL because `src/lib/chat-suggestions.ts` does not exist.

- [ ] **Step 3: Implement `src/lib/chat-suggestions.ts`**

Implement the exact rules above with `DEFAULT_SUGGESTIONS` copied verbatim from the current `suggestions` constant in `chat-view.tsx` (labels and prompts must stay the same, `source: "default"`).

- [ ] **Step 4: Run the generator tests**

Run: `npx vitest run __tests__/chat-suggestions.test.ts`
Expected: PASS.

- [ ] **Step 5: Integrate into `src/components/chat-view.tsx`**

- Remove the hard-coded `const suggestions = [...]` array; import `buildChatSuggestions`, `DEFAULT_SUGGESTIONS` (if needed only for tests, do not re-export from component), and the suggestion-usage functions.
- Add `const [suggestionUsage, setSuggestionUsage] = useState<SuggestionUsage>(EMPTY_SUGGESTION_USAGE);` and a `usageRef = useRef(suggestionUsage)` mirror kept in sync whenever state changes.
- Add an effect keyed on `project.id` that loads `loadSuggestionUsage()` and, if not cancelled, sets both state and `usageRef.current`.
- Compute `const chatSuggestions = useMemo(() => buildChatSuggestions({ project, session, usage: suggestionUsage }), [project, session, suggestionUsage]);`.
- In `submit()` after validating `clean` and before/around `onSend`, record the prompt with `addPromptUsage(usageRef.current, { text: clean, projectId: project.id, at: new Date().toISOString() })`, update the ref/state, and `void saveSuggestionUsage(next)` (never throw or block sending).
- In each suggestion button `onClick`: keep `setDraft(suggestion.prompt)` and record the click with `addClickUsage` using the suggestion label/prompt, `project.id`, and ISO timestamp; persist with `void saveSuggestionUsage(next)`.
- Render `chatSuggestions` with keys `${suggestion.label}-${index}` and keep the existing `aria-label={`Suggestion ${index + 1}: ${suggestion.label}`}` markup.

- [ ] **Step 6: Run full frontend verification**

Run: `npx vitest run __tests__/chat-suggestions.test.ts __tests__/suggestion-usage.test.ts __tests__/app-preferences.test.ts __tests__/a11y.test.ts`
Expected: PASS.
Run: `npm run typecheck`
Expected: exit code 0.
Run: `npm test`
Expected: PASS for all tests.

- [ ] **Step 7: Record changes without committing**

Report files changed. Do not commit.
