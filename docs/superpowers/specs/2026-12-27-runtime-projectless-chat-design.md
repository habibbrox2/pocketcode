# Runtime App: Projectless Chat on First Launch

Date: 2026-12-27
Status: Approved (user approved the proposal on 2026-12-27)

## Intent

The Android runtime app currently blocks the whole workspace with a "Create your first project"
card when no project exists. The user wants the runtime app to stay usable with zero projects and
to open directly on the Chat screen on first launch.

## Goals

- Opening the runtime app with zero projects shows the Chat workspace, not an onboarding gate.
- Chat works without a project: provider selection, sending prompts, runs, messages, and empty-chat
  suggestions (falling back to the existing defaults).
- The user can create or choose a project from the Projects screen, the Context picker, or the
  Files placeholder; once a project exists, everything behaves as before.
- No hidden or auto-created fake project appears in Projects.

## Non-goals

- Changing the remote Next.js + PostgreSQL backend storage model (web keeps its onboarding when
  zero projects exist; the shared UI still renders the onboarding card when there is no session).
- Auto-creating a project when the agent tries to write files (see Decisions).
- Changing provider, backup, or approval behavior.

## Constraints

- Runtime app data model: local Room records store JSON. A projectless session is represented as
  `projectId: ""` (empty string) so `SessionDTO.projectId` stays a `string` and web types do not
  change.
- Existing data stays valid: sessions always have `projectId`; projects deleted cascade their
  sessions; restoring zero projects must still land on Chat.
- No new dependencies or model calls.

## Approaches considered

- **Chosen — projectless chat session.** The local server creates a session with an empty
  `projectId` when no session exists (project-backed when projects exist, projectless otherwise).
  The shared UI treats a session whose project is missing/empty as "No project" and renders the
  workspace with an optional project. File tools are withheld from the agent until a project exists.
- **Rejected — auto-create a default "General" project.** Simpler, but creates an unwanted project
  the user never asked for, appears in Projects, and reappears after the user deletes it.
- **Rejected — silently create a project on first file write.** Hidden side effects and
  surprising scope; blocking writes with a clear message is more honest.

## Design

### 1. Local server (`LocalServer.kt`, `LocalAgent.kt`)

- `buildBootstrap`: when there are no sessions at all, create one for the oldest project if any
  project exists, otherwise a projectless session (`projectId = ""`) with the active provider.
- `POST /api/sessions`: `projectId` becomes optional; missing/blank creates a projectless session.
  A non-blank `projectId` must reference an existing project.
- Agent runs: when the session `projectId` is blank, `tools = emptyList()` and the system prompt
  gets a short note that chat works but file tools are unavailable until a project exists.
  Read/mutation tool entry points also reject a blank project id with a clear message.
- Pure helper `LocalProjectPolicy.kt` (tool name filtering + system prompt note) so it can be unit
  tested without Android/Room.

### 2. Shared UI (`workspace.tsx`, `chat-view.tsx`, `chat-suggestions.ts`)

- New pure helper `resolveActiveProject(projects, session)` in `src/lib/workspace-context.ts`
  returns the matching project or `undefined` (no fallback to `projects[0]`).
- `Workspace` resolves the project from the active session. If there is a session but no project,
  it renders the normal workspace:
  - header breadcrumb shows `no-project`;
  - left PROJECT section shows "No project" (identity + hint to create/open one); QUICK FILES is
    hidden;
  - Files tab shows a "No project selected" placeholder with a button that opens Projects;
  - `New session` posts `{ projectId? }` (omitted when no project) so a projectless session can
    be created;
  - the session drawer eyebrow shows "No project";
  - the onboarding "Create your first project" card remains only when there is no active session
    at all (web zero-project install; local bootstrap always creates a session).
- `ChatView` accepts `project?: ProjectDTO`:
  - Context control shows "No project" and the picker lists projects plus "Create or manage
    projects" (opens the Projects screen);
  - suggestion usage is keyed by `project?.id ?? ""`;
  - "Project file" attachment entry and project-file picker render only when a project exists;
  - empty-chat copy names the project when present, otherwise explains that chat works and a
    project is needed for file work.
- `buildChatSuggestions` accepts an optional project: without one it skips project file/description
  candidates, keeps recent-usage entries for the empty project id, uses a project-less session
  continuation prompt, and fills the rest from `DEFAULT_SUGGESTIONS` (always 3 unique items).

### 3. Docs

- README runtime-app bullets: default Chat now also applies with zero projects (projectless
  chat; file tools need a project).
- ANDROID.md local data bullet: note projectless chat on fresh install.

## Verification

- Vitest: new tests for `resolveActiveProject` and projectless `buildChatSuggestions`; full
  `npm test`, `npm run typecheck`, `npm run lint`.
- Gradle unit test for `LocalProjectPolicy` when the Android SDK/Gradle is available; otherwise
  report BLOCKED with the exact command and reason.
- Diff review of changed files; report untested device steps (no emulator/device run claimed).
