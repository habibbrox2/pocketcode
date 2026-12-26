# Runtime App: Default Chat, Contextual Suggestions, and Device Backup

Date: 2026-12-26
Status: Draft for approval

## Intent

PocketCode's "runtime app" is the Android app built from the Capacitor shell, the bundled
Next.js static UI, and the embedded Kotlin Ktor server (`127.0.0.1:4317`) backed by a Room/SQLite
database (`pocketcode-local.db`). The user asked for three outcomes:

1. **The app always opens on the Chat interface** on every launch.
2. **Empty-chat suggestions adapt** to the current session/project context and the user's
   recent device usage; if no usable context or usage exists, the existing three default
   suggestions are shown.
3. **Runtime app data persists on the device across uninstall/reinstall.** Project data,
   provider data, chat data, etc. must survive a reinstall. Clearing the runtime app's data
   must remove everything. The user chose approach **1 — local encrypted backup in shared
   storage** over Android Auto Backup or manual export/import.

## Goals

- Deterministic startup at the Chat tab, independent of previously used tab or settings.
- Suggestions grounded in real, available client-side data (project, session, device recent
  usage), with the current three fixed suggestions as the universal fallback.
- Reliable, offline, Google-independent backup of all runtime app data on the Android device,
  with user-controlled restore and an in-app full erase.
- No extra model calls, network requests, or new cloud dependencies for any of the above.

## Non-goals

- Cloud sync, cross-device transfer, or Google Auto Backup.
- Changing the remote Next.js + PostgreSQL backend's storage model.
- Generating suggestions with a model or server round trip.
- Keeping Web/PWA users' data across a browser storage clear (only the Android runtime app is
  in scope for device backup).
- Automatic restore after an OS "Clear data" without any user action (see platform constraint).
- Passphrase rotation/change UI in the first slice (can be added later; see open items).

## Anti-goals

- Storing provider API keys or connector tokens in plaintext, in logs, or in an unencrypted
  shared file.
- Sending project files or transcripts to any third party to produce suggestions.
- Pretending OS "Clear data" can erase an external backup file automatically; the UI must be
  truthful about what is and is not erased.

## Constraints and platform facts

- Uninstall and Android Settings → Clear data both wipe app-private storage (`/data/data/<pkg>`
  including the Room database), the Android Keystore key used by `SecretBox`, and WebView
  local storage. Only files in shared storage (or cloud/system backup) survive uninstall.
- On scoped storage (targetSdk 36), files an app created in `MediaStore.Downloads` are
  attributed to the previous installation after uninstall; docs require
  `READ_EXTERNAL_STORAGE` to access them again and direct access to non-media Downloads files
  requires Storage Access Framework. Therefore **SAF** is the reliable way to keep and re-open
  a backup after reinstall without broad storage permissions.
- SAF persisted URI permissions are lost on uninstall / Clear data. The backup file remains in
  the user-selected folder, but the app must ask the user to pick that folder (or file) again
  to restore.
- From the app's point of view, a fresh install after uninstall and an OS Clear data produce the
  same empty private state. They cannot be told apart. A backup outside app-private storage
  therefore cannot be automatically deleted by OS Clear data. In-app "Clear all data" can delete
  both internal data and the backup file while its SAF permission is held.
- Android Keystore keys do not survive uninstall, so existing Keystore-encrypted provider keys
  and connector tokens cannot be decrypted on a fresh install. They must be re-encrypted for the
  backup under a key the user can recover (backup passphrase).
- Local server data kinds today: `preference`, `catalog`, `project`, `file`, `provider`,
  `session`, `run`, `message`, `toolAction`, `memory`, `connector`. Client device state today:
  `CapacitorStorage` SharedPreferences (workspace preferences, server URL), WebView
  `localStorage` (`pocketcode:chat-selection`), and future suggestion-usage storage.

## Approaches considered

### Always open Chat

There is one sensible approach: stop restoring the last-used tab / `defaultTab` at launch and
always initialize the workspace on Chat. Other approaches (e.g., keep restoring last tab but
change the default) do not meet "always opens Chat".

### Suggestions

- **Chosen — deterministic client-side generator** from current project/session and
  device-saved recent usage, with fixed defaults as fallback. Offline, free, fast, testable.
- Rejected — ask the model to generate suggestions. Adds latency/cost/network dependency and
  breaks in offline or unconfigured states.
- Rejected — store suggestions server-side. Adds API/schema surface and stale-state problems
  for an empty-chat convenience feature.

### Device persistence

- **Option 1 (chosen by user) — local encrypted backup in shared storage + restore flow.**
  - Sub-choice: **SAF user-selected folder** rather than `MediaStore.Downloads`. MediaStore
    access to previously installed app files is not reliable under scoped storage (see
    constraints); SAF works across all target devices, needs no broad permission, and lets the
    user keep the backup in Documents/Downloads/Drive-like providers.
- Rejected — Android Auto Backup (Google Drive). Unavailable on de-Googled/FOSS devices,
  requires backup settings/account/Wi-Fi, 25 MB limit, scheduled rather than immediate; still
  cannot restore Keystore-encrypted secrets.
- Rejected — manual export/import only. Does not meet "reinstall keeps data" without extra
  steps and gives no automatic protection.

## Design

### 1. Default Chat on launch

- `src/components/workspace.tsx`: remove restoring `preferences.tab` from local workspace
  preferences and remove the `appliedDefaultTab`/`defaultTab` startup branch. Initial tab is
  always `"chat"`. Session restoration (`sessionId`) and `?setup=1` provider modal behavior stay.
- Stop writing `tab` in `writeWorkspacePreferences`; keep `sessionId` and `selectedPath`. Old
  stored objects with `tab` are simply ignored.
- Remove the "Default tab" selector from App settings and drop `defaultTab` from
  `AppPreferences`, `sanitizePreferences`, cloud/Next preferences handling if any, Kotlin
  `defaultPreferences`/`updatePreferences` lists, and `AppScreen` description text ("Default
  tab, haptics, ..." → update copy). Legacy stored `defaultTab` keys remain harmless and are
  ignored.
- Switching tabs during a session still works; the constraint is only on launch.
- Update README/ANDROID notes if they mention default-tab configurability.

### 2. Contextual chat suggestions

**Rendering point:** keep suggestions in the Chat empty state (no messages) and replacing the
hard-coded `suggestions` constant in `src/components/chat-view.tsx`.

**New pure module `src/lib/chat-suggestions.ts`:**

- `DEFAULT_SUGGESTIONS`: the current three `{ label, prompt }` items, unchanged in content.
- `buildChatSuggestions({ project, session, usage }): Suggestion[]` where `Suggestion` is
  `{ label: string; prompt: string; source: "recent" | "project" | "session" | "default" }`.
  Always returns exactly 3 items, deduplicated by normalized label/prompt.
- Deterministic rules (no network, no randomness):
  1. **Recent-usage candidates** (scoped to the current project; device recent list up to 8
     entries each):
     - If the newest recorded suggestion click or submitted prompt for this project exists,
       offer it as a suggestion (e.g. label `Again: <short label or prompt excerpt>`, prompt is
       the stored prompt).
     - If recent entries contain keywords such as `test`, `review`/`audit`, `fix`/`bug`,
       `refactor`, or `docs`, use the matching intent to choose the action verb for the
       project-context candidate below (e.g. `Add tests for <file>`, `Audit <file>`,
       `Fix issues in <file>`, `Refactor <file>`, `Update docs in <file>`). This makes recent
       usage shape the next suggestion without calling a model.
  2. **Project-context candidates**:
     - Pick a focus file: the most recently updated file in the project (tie-break by path).
     - If a focus file exists: suggestion referencing the focus file and project name
       (label `Review <file path>` or the keyword-derived verb; prompt names the file path and
       asks for a focused, grounded change).
     - If the project has a non-empty description: a planning/next-step suggestion that quotes
       a trimmed portion of the description and asks for the next concrete task grounded in
       project files.
  3. **Session-context candidates**:
     - If the session title is meaningful (not `"New session"`), offer a "Continue <title>"
       suggestion referencing the project; if the session has custom `systemPrompt`, a
       suggestion to apply it to the current project may be used instead. Skip when neither is
       meaningful.
  4. Fill any remaining slots from `DEFAULT_SUGGESTIONS` in order. If no project/session/recent
     candidate is usable, the result is exactly the three defaults.

**Device recent-usage storage (`src/lib/device-storage.ts` + `src/lib/suggestion-usage.ts`):**

- A shared device-storage helper uses `@capacitor/preferences` on native and `localStorage` on
  web, so native values live in the `CapacitorStorage` SharedPreferences and can be included in
  the device backup. Existing `client-preferences.ts` already uses Preferences on native;
  `chat-selection.ts` and the new suggestion-usage store will move to this helper on native
  (with graceful localStorage fallback where appropriate; loading becomes async and workspace
  boot waits for it before applying chat selection).
- Storage key: `pocketcode:suggestion-usage-v1` containing:
  `{ prompts: Array<{ text, projectId, at }>, clicks: Array<{ label, prompt, projectId, at }> }`.
- Limits and hygiene: newest-first, dedupe identical text/prompt, keep at most 8 of each.
  Prompts are trimmed and only stored when 1–600 characters; attachments are never stored.
  Storage failures are silent and non-blocking.
- ChatView records a usage entry when a suggestion is clicked (it fills the draft, as today)
  and when a task is submitted (`submit()`), then recomputes suggestions from the updated
  state when the empty state is shown again. Usage is loaded on mount / project change without
  blocking chat rendering.

**"Current session" scope:** the existing `project`, `session`, and `messages` props are the
source of truth; no new backend fields or APIs. Suggestions remain hidden once a conversation
has messages, as today.

### 3. Device backup and restore (Android runtime app)

**Scope of data**

- All Room records in `pocketcode-local.db` (all kinds listed in constraints).
- Provider API keys (`apiKeyEncrypted`) and connector tokens (`tokenEncrypted`) are decrypted
  with the current install's `SecretBox` when creating a snapshot, included inside the
  encrypted payload, and re-encrypted with the new install's `SecretBox` on restore. If a
  secret cannot be decrypted, the record is kept without the secret.
- Client device preferences in the `CapacitorStorage` SharedPreferences (workspace prefs, chat
  selection, suggestion recent usage, backup-prompt-seen flag, server URL). On native these
  keys must be stored in Capacitor Preferences so Kotlin can snapshot/restore them.
- Excluded: Keystore keys themselves, the backup configuration file
  (`pocketcode_backup` prefs), caches, static assets, remote backend data.

**Backup location and management**

- User picks a backup folder through Android SAF (`ACTION_OPEN_DOCUMENT_TREE`), typically
  `Documents/PocketCode`. The app takes persistable read/write permission for the current
  install and stores the tree URI in private SharedPreferences.
- Snapshot files live in that folder, e.g. `pocketcode-backup.pcb` plus a previous-version
  fallback. Writes go to a temporary document then replace the active snapshot so a killed
  process does not leave a half-written file. Restore validates the envelope/checksum and uses
  the newest valid snapshot; if one is corrupt it falls back to the previous.
- A native Capacitor plugin (`DeviceBackupPlugin`, registered in `MainActivity` alongside the
  existing plugins) owns the whole backup lifecycle: SAF folder picking, the folder URI, the
  passphrase-derived key, snapshot read/write, restore, delete, status, and clear. JS calls
  plugin methods directly over the Capacitor bridge; folder URIs and passphrases never travel
  through HTTP or loopback endpoints, and the local Ktor server gains no new backup routes
  (the existing unauthenticated loopback API is not widened). The plugin validates every
  user-supplied value natively and only uses URIs it obtained from SAF itself.
- `LocalStore` mutations notify the in-process `BackupManager` (Kotlin), not an HTTP endpoint.
  Frontend device-preference writes call a `DeviceBackupPlugin.syncNow()` method.
- Backup UI is shown only in the embedded local runtime on native (gate with
  `isEmbeddedLocalOrigin()` / Capacitor native and plugin availability); the remote Next.js
  mode keeps current behavior and shows no backup controls.

**Encryption and passphrase**

- On setup the user chooses a backup passphrase (minimum 8 characters, entered twice, never
  stored in plaintext) and picks the backup folder.
- KDF: PBKDF2 with HMAC-SHA256 where available (API 26+; HMAC-SHA1 fallback on API 24–25),
  random 16-byte salt, high iteration count (e.g. 200,000). Cipher: AES-256-GCM with random
  12-byte nonce.
- Envelope: versioned header containing format version, KDF params (algorithm, salt,
  iterations), cipher name, nonce, and GCM ciphertext; plaintext payload is JSON with
  `createdAt`, app version, all records, decrypted secrets, and client preferences.
- **Passphrase and automatic backup:** the derived key is wrapped with the existing Android
  Keystore `SecretBox` and stored in private `SharedPreferences("pocketcode_backup")` together
  with folder URI, salt, iterations, and enabled flag. That lets automatic backups run without
  re-entering the passphrase during the install. Uninstall/Clear data removes this wrapper and
  the Keystore key, so a restore always requires the passphrase again; after a successful
  restore the key is wrapped fresh with the new install's Keystore key.
- Wrong passphrase or corrupt data → GCM authentication fails; show an error and modify
  nothing (restore is transactional: decrypt and validate everything before replacing data).
- This is a deliberate call: to keep "all provider data" restorable, API keys/tokens are
  inside the passphrase-encrypted backup. A user who forgets the passphrase cannot restore the
  backup and can delete it.
- **Existing backup in the chosen folder:** setup never silently overwrites a snapshot. If the
  chosen folder already contains app snapshots, show a choice: restore from that backup
  (requires its passphrase) or replace it with a new backup (explicit confirmation). A
  snapshot from an unknown passphrase is treated the same way; old snapshot files are deleted
  only after the new snapshot has been written and verified.

**Backup triggers and failure handling**

- Hook `LocalStore` write/delete/clear mutations to schedule a debounced snapshot (leading
  immediate write for the first change, trailing ~2 s) through a serialized coroutine worker on
  `Dispatchers.IO`. A persisted dirty marker is set before a mutation and cleared after a
  successful snapshot; if the app starts with a dirty marker it snapshots immediately
  (catch-up).
- Frontend device-preference writes call `DeviceBackupPlugin.syncNow()` (debounced) and
  `MainActivity.onStop` flushes pending changes. Automatic backup is explicitly best-effort
  for an abrupt force-stop: UI shows the last successful backup time, a "Back up now" action,
  and an error/status state rather than claiming guaranteed instant capture.
- Snapshot creation, restore, clear, setup, and delete share one exclusive maintenance gate;
  failures are logged locally without blocking normal app use.
- **Consistency and crash atomicity:** snapshots read all Room tables in one Room transaction
  so the DB part is a consistent point in time; client preferences are read under the same
  gate. Restore writes the validated decrypted payload to a private staging file, sets a
  `restoreInProgress` marker, applies preferences and DB in a transaction, updates backup
  config, then clears the marker. On startup, if the marker still exists, the staged payload
  is re-applied to completion (or rolled back) so a process death mid-restore cannot leave a
  mix of old and new data.
- **Quiescing agent work:** Restore and Clear all data are refused while a run is active
  (running/awaiting approval) unless the user first stops/finishes it. During restore/clear,
  the maintenance gate also blocks new agent runs and `LocalStore` writes; any in-flight agent
  coroutine is cancelled and awaited before data is replaced so stale coroutines cannot write
  into restored data.
- Add a Room DAO `all()` and a transactional replace-all path for restore.
- **Size ceiling:** snapshots are capped at 25 MiB of encrypted payload. If the workspace
  exceeds it, the backup fails with a visible "Backup too large" status and the previous
  snapshot is kept. Streaming/chunked snapshots are out of scope for the first slice.

**Restore flow after reinstall / OS Clear data**

- On a fresh install the workspace has no project and shows the existing "Create your first
  project" screen. Add a prominent **"Restore from backup"** action there (and in Privacy →
  Device backup for existing installs, with a warning that it replaces current device data).
- Tapping it opens the SAF folder picker; the app reads the latest valid snapshot, asks for
  the backup passphrase, decrypts, validates, then atomically replaces Room records, restores
  secrets with a fresh `SecretBox` encryption, restores `CapacitorStorage` values, persists
  the folder permission for future automatic backups, reconciles transient run/session states
  (no stale "running" state after restore), and reloads the workspace.
- There is no silent auto-restore: after an OS Clear data the app cannot distinguish the empty
  state from a reinstall, so the user explicitly chooses Restore. Choosing not to restore
  leaves the backup file untouched until deleted.

**In-app "Clear all data"**

- Add a danger action in Privacy → Device backup (typed confirmation, like the existing
  "Delete all stored sessions" sheet, e.g. type `CLEAR ALL`).
- It deletes only the app's snapshot files through the held SAF folder URI, clears the backup
  configuration (wrapped key, salt, folder URI, enabled flag), clears all Room records, clears
  device client preferences (workspace/chat-selection/suggestion-usage/backup-prompt flag), and
  reloads the app to the empty workspace. Remote/Web mode is unchanged.
- If the snapshot file cannot be deleted (SAF permission lost, folder/provider unavailable),
  the operation aborts before clearing local data and reports: "Could not delete the device
  backup, so nothing was cleared." A separate, explicitly labeled fallback may clear only
  device data while stating that the external backup file remains (or the user can delete the
  folder/file manually). The UI never reports full erasure while a backup file still exists.

**First-run setup prompt**

- When the embedded runtime app first has user data (e.g. a project/provider exists) and no
  backup is configured or previously declined, show a one-time sheet: "Keep your data across
  reinstalls" with **Set up backup** (folder picker → passphrase sheet) and **Not now**.
  Declining is remembered in device preferences; backup can be enabled later from Privacy →
  Device backup.
- Status surface in Privacy → Device backup: enabled/disabled, last backup time, Set up /
  Back up now / Delete backup / Restore from backup / Clear all data actions, all invoked via
  `DeviceBackupPlugin` methods. Errors for wrong passphrase, corrupt backup, or missing folder
  permission are returned as readable plugin errors.

**Platform boundary to surface in UI copy**

- In-app "Clear all data" erases internal data and the backup file.
- Android Settings → Clear data wipes app-private data and revokes the folder permission, but
  the backup file remains in the user-selected folder (the OS does not let us distinguish it
  from uninstall). The app starts fresh and will not auto-restore; the user can restore it via
  "Restore from backup" or delete the folder manually. This is the accepted tradeoff of the
  chosen local-backup approach.

## Decisions made

User-confirmed:
- Always open Chat on launch.
- Suggestions from current session/project context + device recent usage, fallback to the
  three existing defaults.
- Approach 1 (local encrypted backup in shared storage) with restore prompt and in-app
  "Clear all data"; OS Clear data cannot erase the shared backup automatically.

My calls (reviewable):
- SAF user-selected folder instead of MediaStore Downloads, because scoped-storage access to
  previous-install non-media files is unreliable without broad permissions.
- Passphrase-based backup encryption that includes provider API keys and connector tokens,
  with the derived key wrapped by Android Keystore for automatic backups during an install.
- Store suggestion recent usage in device storage (Capacitor Preferences on native,
  localStorage on web), not browser cookies; deterministic keyword/template generation, no
  model call.
- Remove the "Default tab" setting/field because launch is always Chat.
- All backup operations live in a native Capacitor plugin over the Capacitor bridge, not in
  new loopback HTTP endpoints, so folder URIs and passphrases never cross the unauthenticated
  local-network boundary.
- Setup refuses to overwrite an existing snapshot without an explicit restore-or-replace
  choice.
- Clear all data aborts if the backup file cannot be deleted; a separate, clearly labeled
  device-only clear is the only fallback, and the UI never claims erasure while a backup
  remains.
- Restore/clear quiesce active runs and use a private staging file + `restoreInProgress`
  startup recovery for cross-store consistency.
- Automatic backups are debounced with dirty-marker startup catch-up and app-background flush;
  the UI shows last-backup time and a manual "Back up now" action instead of promising instant
  capture.
- A 25 MiB snapshot ceiling is enforced with a visible "Backup too large" error.
- Backup UI only in embedded Android runtime; remote/web builds unchanged.

## Open items for the builder

- Final copy/styling of the backup sheets and first-run prompt within existing NativeSheet
  patterns.
- Exact atomic-replace mechanics on SAF document URIs (temp document + rename/replace, fallback
  copy) and handling providers that do not support rename.
- How to reconcile `awaiting_approval` runs/pending tool actions on restore versus failing
  incomplete `running` runs; verify against `LocalAgentEngine`.
- Whether a passphrase-change action is added now or deferred (non-goal for the first slice).
- Device/emulator verification plan for uninstall → reinstall → restore and Clear data flows.
