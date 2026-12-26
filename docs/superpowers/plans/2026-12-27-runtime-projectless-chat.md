# Runtime Projectless Chat Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** The Android runtime app opens directly on the Chat workspace with zero projects and can chat without a project.

**Architecture:** The embedded Kotlin server auto-creates a projectless session (`projectId = ""`) when no session exists and withholds file tools from projectless runs. The shared React workspace treats the active session's project as optional (resolved without a `projects[0]` fallback) and renders the normal Chat UI with a "No project" context.

**Tech Stack:** Kotlin/Ktor/Room (embedded server), Next.js static React/TypeScript UI, Vitest, JUnit.

**Spec:** `docs/superpowers/specs/2026-12-27-runtime-projectless-chat-design.md`

## Global Constraints

- `SessionDTO.projectId` stays `string`; projectless is `""`.
- Do not change the Next.js + PostgreSQL backend storage model.
- Do not auto-create a hidden/default project.
- Do not commit, push, or alter Git history unless the user explicitly asks (overrides skill commit steps).
- Projectless agent runs expose no file tools.

## Review Focus

- Projectless session opened while projects exist later (e.g. user creates a project then returns to the projectless session in the drawer): project must resolve to `undefined`, never to `projects[0]`.
- Deleting the last project or clearing sessions on a zero-project install: bootstrap must create a projectless session and the UI must stay on Chat.
- Agent behavior without a project: no `tools` field sent; no orphan files written under `""`; prompt tells the model chat works but file tools are unavailable.
- Empty-chat suggestions without a project: always 3 unique suggestions, no crash on missing project.
- Provider not configured and no project: Chat shows the "Connect a model to begin" action (not blocked by onboarding).

---

### Task 1: Local server projectless session + tool policy

**Files:**
- Create: `android/app/src/main/java/app/pocketharness/claude/local/LocalProjectPolicy.kt`
- Create: `android/app/src/test/java/app/pocketharness/claude/local/LocalProjectPolicyTest.kt`
- Modify: `android/app/src/main/java/app/pocketharness/claude/local/LocalServer.kt`
- Modify: `android/app/src/main/java/app/pocketharness/claude/local/LocalAgent.kt`

**Interfaces:**
- Produces: `fun toolNamesForSession(projectId: String, fileToolsEnabled: Boolean, allToolNames: List<String>, mutatingToolNames: Set<String>): List<String>`
- Produces: `fun systemPromptForSession(projectId: String, sessionPrompt: String, defaultPrompt: String): String`
- Produces: `const val NO_PROJECT_TOOL_ERROR: String`

- [ ] **Step 1: Write failing JUnit tests** for `LocalProjectPolicyTest.kt`: blank project returns empty tool names; blank project prompt appends the no-project note; non-blank project keeps tools (fileTools on/off) and prompt unchanged.
- [ ] **Step 2: Run the test** (`android` dir): `.\gradlew.bat :app:testDebugUnitTest --tests "app.pocketharness.claude.local.LocalProjectPolicyTest"`; expect failure (unresolved helper).
- [ ] **Step 3: Implement `LocalProjectPolicy.kt`** and wire it into `LocalAgent.kt` (`driveRun` tools + system prompt; reject blank project in `executeReadTool` and `previewMutation` with `NO_PROJECT_TOOL_ERROR`).
- [ ] **Step 4: Update `LocalServer.kt`**: `buildBootstrap` creates a session (oldest project or `""`) whenever `sessionRows.isEmpty()`; `POST /api/sessions` accepts optional `projectId` (blank allowed, non-blank must exist).
- [ ] **Step 5: Re-run Gradle test** if Gradle/SDK is available; otherwise record BLOCKED with the exact command output.
- [ ] **Step 6: Do not commit** (user has not authorized commits).

### Task 2: Shared UI projectless Chat

**Files:**
- Create: `src/lib/workspace-context.ts`
- Create: `__tests__/workspace-context.test.ts`
- Modify: `src/lib/chat-suggestions.ts`
- Modify: `__tests__/chat-suggestions.test.ts`
- Modify: `src/components/chat-view.tsx`
- Modify: `src/components/workspace.tsx`
- Modify: `src/app/globals.css`
- Modify: `README.md`
- Modify: `ANDROID.md`

**Interfaces:**
- Produces: `resolveActiveProject(projects: ProjectDTO[], session: SessionDTO | null | undefined): ProjectDTO | undefined`
- Consumes: `buildChatSuggestions({ project?: ProjectDTO; session: SessionDTO; usage?: SuggestionUsage })`
- Consumes (Task 1): `POST /api/sessions` accepts omitted `projectId`; bootstrap returns a projectless session with `projectId: ""`.

- [ ] **Step 1: Write failing Vitest tests** for `resolveActiveProject` (`""` and unknown ids → `undefined`; matching id → project; never `projects[0]`) and add projectless `buildChatSuggestions` cases (3 unique defaults; session title prompt has no project name; usage with `projectId: ""` is used).
- [ ] **Step 2: Run** `npx vitest run __tests__/workspace-context.test.ts __tests__/chat-suggestions.test.ts`; expect failure.
- [ ] **Step 3: Implement `workspace-context.ts` and optional-project `chat-suggestions.ts`; re-run those tests PASS.**
- [ ] **Step 4: Update `workspace.tsx` and `chat-view.tsx`** per spec section 2 (optional project, no-project UI states, New session optional projectId, Files placeholder, context menu, attachment gating, onboarding only when no session).
- [ ] **Step 5: Add `.workspace-no-project` CSS** in `src/app/globals.css` and update README/ANDROID notes.
- [ ] **Step 6: Run** `npm run typecheck`, `npm run lint`, `npm test`; inspect the full `git diff`.
- [ ] **Step 7: Independent self-review of the diff** against spec and Review Focus; fix findings and rerun affected checks.
- [ ] **Step 8: Do not commit**; report changed files, commands, outcomes, and limitations.
