# PocketCode — Full Project Audit

**Audit date:** 2027-01-01
**Scope:** Web app (Next.js 16 / React 19 / Drizzle / PostgreSQL), API routes, agent runtime, Android Capacitor shell (Kotlin/Java), CI/CD, tests, docs, repository hygiene.
**Method:** Static review of every source file in `src/`, `android/`, `scripts/`, `.github/`, `__tests__/`, plus execution of the project's own quality gates and production builds.

---

## 1. Executive summary

PocketCode is a genuinely substantial project: a provider-agnostic coding harness with a real Capacitor/Kotlin local server, an approval-gated agent loop, encrypted credential storage, and an unusually careful encrypted-backup subsystem. The engineering in the backup/crypto area is well above average, and the web build pipeline is healthy.

The audit nevertheless found **several functional bugs and one architectural security gap** that should be fixed before this is exposed to anyone other than the author:

- **No authentication or authorization exists on any API route.** Combined with an encouraging "deploy your HTTPS backend" story, this is the single largest risk.
- **Server-side request forgery** is reachable through provider/connector testing endpoints, with no private-host filtering (unlike the web tools, which do filter).
- **The connector OAuth flow is broken end-to-end** (the UI calls routes that do not exist and discards the authorization URL).
- **The "MCP Servers" settings UI is dead code** wired to `/api/mcp/*` routes that do not exist.
- **`agent/stop` does not stop a run** — it only rewrites the database row while the in-flight loop keeps calling the model and later overwrites the status.

Everything else is medium/low: dead code, stale docs and scripts, unenforced CI gates, lint suppression on the largest UI files, and a handful of lifecycle/performance nits.

### Health score

| Dimension | Score | Note |
|---|---|---|
| Build & tooling | 4/4 | `typecheck`, `lint`, `test`, `build`, `build:static` all pass |
| Security | 1/4 | No auth; SSRF in provider/connector paths; broken OAuth |
| Functional correctness | 2/4 | Several real bugs in connectors, stop, local server |
| Test coverage | 2/4 | Good pure-logic tests; tautological tests; no API/integration tests |
| Maintainability | 2/4 | Dead modules, lint blind spots, doc drift, committed artifacts |
| Native/Android | 3/4 | Strong crypto + backup design; a few lifecycle risks |
| **Overall** | **~6/10** | Solid foundation, needs a security and correctness pass |

---

## 2. Verification performed

| Check | Command | Result |
|---|---|---|
| Type check | `npx tsc --noEmit` | ✅ 0 errors |
| Lint | `npx eslint .` | ✅ 0 errors (but see §6.4 — 8 files are ignored) |
| Unit tests | `npx vitest run --dir __tests__` | ✅ 19 files, 127 tests passed |
| Production build | `DATABASE_URL=… npm run build` | ✅ 25 routes, middleware proxy emitted |
| Static export (Android/PWA) | `DATABASE_URL=… npm run build:static` | ✅ `out/index.html`, `out/workspace/index.html`, `out/manifest.webmanifest` produced |
| Manual source review | all of `src/**`, `android/**`, `scripts/**`, `.github/**` | findings below |

---

## 3. Critical findings

### C1 — No authentication or authorization on any API route (High / security)

Every route under `src/app/api/**` is unauthenticated. `GET /api/bootstrap?sessionId=…` returns providers, projects, **all files**, sessions, the active transcript (including base64 attachments), memories, and preferences for any caller-chosen session id. `DELETE /api/projects?id=…`, `DELETE /api/sessions/clear`, `POST /api/agent`, `PATCH /api/preferences`, etc. are equally open. `src/proxy.ts` restricts **CORS origins only**, which is not access control.

There is no session/user model, no API token, no middleware check, and no rate limiting. `SECURITY.md` acknowledges "your hosting environment still needs its own access controls", and the README/CI actively promote deploying a public HTTPS backend. Anyone who can reach the origin can read and destroy all workspace data and spend the configured provider credits.

**Recommendation:** put the backend behind authentication (reverse-proxy basic auth / OAuth, or an app-level token checked in `proxy.ts`), or explicitly document and enforce single-user private-network deployment. Add rate limiting on `POST /api/agent` and provider-test endpoints.

### C2 — SSRF through provider and connector endpoints (High / security)

`validateBaseUrl` (`src/lib/provider.ts`) accepts any `http:`/`https:` host, including `127.0.0.1`, `10.x`, `169.254.169.254`, and `*.internal`. The following routes make server-side requests to a client-supplied URL:

- `POST /api/providers/test` (`src/app/api/providers/test/route.ts`)
- `POST /api/providers/models` (`src/app/api/providers/models/route.ts`)
- `POST /api/connectors` and `POST /api/connectors/test` (`src/app/api/connectors/route.ts`, `.../test/route.ts`) — the latter also **sends the stored bearer token** to the attacker-chosen host.

`src/lib/web-tools.ts` is the counterexample: `assertFetchableUrl` correctly rejects loopback/RFC1918/link-local/single-label hosts and re-validates every redirect. That protection was never applied to the provider/connector paths. Combined with C1, an unauthenticated attacker can port-scan and read internal services from the backend and exfiltrate connector tokens.

**Recommendation:** reuse `assertFetchableUrl` (or an equivalent allowlist/denylist) in `validateBaseUrl` and in the connector URL validation; never send credentials to a host the user did not already have configured.

### C3 — Connector OAuth flow is broken end-to-end (High / functional)

`ConnectorBrowseScreen` (`src/components/project-connector-screens.tsx`) and the server route (`src/app/api/connectors/oauth/route.ts`) do not agree:

| UI call | Actual route | Result |
|---|---|---|
| `POST /api/connectors/oauth/start` with `{endpoint, redirectUri, clientId}` | `POST /api/connectors/oauth` with `{action:"start", endpoint}` | 404; the server also requires `action` |
| `POST /api/connectors/oauth/complete` with empty `codeVerifier`/`clientId`/`tokenEndpoint` | same route with `action:"complete"` | 404; server requires all three fields |

Additional defects in the same flow:

- `startOAuth` receives `started.json()` (which contains `authorizationUrl`, `codeVerifier`, `state`, `clientId`, `tokenEndpoint`) and **discards it** — the authorization URL is never opened, and the PKCE verifier is lost, so a later exchange is impossible even if the route matched.
- `completeOAuth` would then `POST /api/connectors` with `token: data.connector.tokenEncrypted`, i.e. it would store the **encrypted ciphertext blob as if it were a plaintext token**.
- `CustomConnectorSheet` pre-fills the token field with `connector.keyHint` due to an operator-precedence bug — `setToken(preset?.url ?? connector?.hasToken ? (connector?.keyHint ?? "") : "")` parses as `(preset?.url ?? connector?.hasToken) ? … : ""`.
- `oauthMode` is derived from `preset.oauthSupported ?? connector.hasToken`, and when it is true the save path sends `token: ""` — so authenticated connectors can never be saved with a credential.

**Recommendation:** delete the dead flow or reimplement it against the real `startOAuth`/`exchangeOAuthCode` contract, persisting `codeVerifier`/`state`/`tokenEndpoint` between the two steps and opening `authorizationUrl`.

### C4 — "MCP Servers" settings UI is dead code (High / functional)

`src/lib/mcp-services.ts` (282 lines) calls `/api/mcp/{id}/tools`, `/api/mcp/{id}/errors`, `/api/mcp/errortracker`, etc. **No `/api/mcp` route exists** (verified). `SettingsPanel` (`src/components/settings-panel.tsx:95,117`) exposes this UI:

- "Refresh Tools" → `mcpListTools("default")` → 404 → **unhandled promise rejection, no user feedback**.
- "Add MCP Server" → `mcpAddServer` → 404 → `alert("Request failed (404)")`.

`src/lib/mcp-error-types.ts` exists only for this module, and `McpServerDTO`/`McpTool` are duplicated in `src/lib/types.ts`. This is a leftover feature surface that makes the app look capable of MCP server management when it is not.

**Recommendation:** remove the UI + `mcp-services.ts` + `mcp-error-types.ts`, or implement the routes. Do not ship a control that always 404s.

### C5 — `agent/stop` does not stop the run (High / functional)

`POST /api/agent/stop` (`src/app/api/agent/stop/route.ts`) updates the `runs` row to `cancelled` and the session to `idle`, then returns. The in-flight `driveRun` loop (`src/lib/agent.ts`) has **no cancellation signal** and continues: it keeps calling the provider, executing tools, and on completion writes `status:"completed"` back to the same run row. The user is told "Run stopped" while the model keeps running and billing. The Kotlin path has the identical defect (`LocalAgentEngine.driveRun` is not cancelled by the stop route).

**Recommendation:** thread an `AbortSignal`/cancellation flag from the stop route into the run (e.g. a `AbortController` registry keyed by run id, or a `stop_requested` column checked each loop iteration), and have `driveRun` persist `cancelled` when it observes the stop.

---

## 4. Medium findings

### M1 — Local Ktor server returns HTML 200 for unknown `/api/*` paths
`LocalServer.staticRoutes` registers a catch-all `get("/{path...}")` after the API routes. A request to `/api/anything-unknown` falls through to it; because the path contains no `.`, the handler serves `public/workspace/index.html` with **HTTP 200**. API typos are masked as successful HTML responses. Return a JSON 404 for anything under `/api/`.

### M2 — Test suite contains tautological tests
`__tests__/api.test.ts` and `__tests__/component.test.ts` are `expect(true).toBe(true)` placeholders; `__tests__/seed.test.ts` only checks that a file exists. That is ~8 of the 127 "passing" tests. There are **no tests for API routes, the agent loop, connectors/OAuth, or the backup JS flow**, and no DB integration tests. The genuinely good tests (`provider`, `codesandbox-sandbox`, `web-tools`, `device-backup`, `chat-suggestions`, `suggestion-usage`) are undermined by the padding.

### M3 — `scripts/pre-workflow-check.js` is a stale no-op
It looks for `src/provider-modal.tsx`, `src/chat-view.tsx`, `src/workspace.tsx` — the real files are under `src/components/`. Every check silently skips. `checkAlternative` returns `true` for lint and test failures. `npm run preworkflow` therefore always reports success regardless of state.

### M4 — CI quality gates are not enforced
- `cl-test.yml`: lint step has `continue-on-error: true`.
- `release-prod.yml`: typecheck, lint **and** test all have `continue-on-error: true` ("best-effort; cl-test is gating").
- `build-apk.yml` runs typecheck/lint but no tests.
- `agents.md` claims `type-check`, `lint`, `test` are required status checks and that a `v*` tag triggers a release (it explicitly says the opposite elsewhere). The documented branch-protection model does not match the workflows.

### M5 — ESLint blind spots on the largest UI files
`eslint.config.mjs` blanket-ignores `chat-view.tsx`, `workspace.tsx`, `settings-screens.tsx`, `files-view.tsx`, `provider-modal.tsx`, `settings-panel.tsx`, `project-connector-screens.tsx`, `video-recorder.tsx` — precisely the files with hook-dependency/state-in-effect debt. Known consequences: `ApprovalDock`'s voice effect omits `actions`/`onResolve`/`notify` from its dependency array, and `workspace.tsx` carries an `eslint-disable-next-line react-hooks/exhaustive-deps` for the chat-selection sync. Stale-closure risk is real.

### M6 — Inconsistent API base usage (breaks remote-backend mode)
`ChatView`'s stop button uses raw `fetch("/api/agent/stop")`, and `ConnectorBrowseScreen`'s OAuth helpers use raw `fetch("/api/...")`. Everywhere else the code correctly uses `apiFetch`, which prefixes the configured `NEXT_PUBLIC_API_BASE_URL`. In native live-reload or any remote-server deployment these calls hit the wrong origin and fail. Use `apiFetch` consistently.

### M7 — Unbounded request bodies
`POST /api/files` accepts arbitrarily large `content` (the `PUT` path correctly caps at 1 MB); `POST /api/agent` and `POST /api/memories/generate` call `request.json()` with no size check. Combined with C1 this is a memory/DoS vector.

### M8 — Run history semantics
`retryRun` re-drives the **same** run row instead of creating a new run, so a "retry" rewrites the original run's status/history. `resolveRunActions(runId, decisions)` ignores the `sessionId` supplied by the route, so it never checks that the run belongs to that session. Minor, but both are correctness/audit-trail issues.

### M9 — Polling cost
`workspace.tsx` re-fetches `/api/bootstrap` every 3.5 s while a run is active. `getBootstrap` selects **all** projects, **all** files, all providers, up to 40 sessions, and up to 400 messages, then maps every file into every project DTO. On a large workspace this is a heavy polling loop. Consider a session-scoped lightweight endpoint.

### M10 — Android lifecycle risks
- `BackupRuntime.init()` is called from `MainActivity.onCreate` (main thread) and `recoverIfNeeded()` can `runBlocking(Dispatchers.IO) { … }` when a restore was interrupted — a potential ANR on a large payload.
- `AppLockPlugin.authenticate` calls `getActivity().runOnUiThread` without a null check.
- `LocalDatabase` uses `fallbackToDestructiveMigration()` — a schema change silently wipes all local data.
- `SecretBox.decrypt` returns `""` on any Keystore failure; after a non-backup reinstall, stored provider keys silently become empty and tests fail with opaque provider errors rather than a clear "credential unavailable" message.

### M11 — Provider edit silently changes the active provider
`ProviderModal.save` always sends `isActive: true` in the PATCH body for an existing provider. `src/app/api/providers/[id]/route.ts` then deactivates every other provider. Editing an unused provider therefore silently makes it active for new sessions.

---

## 5. Low / polish

- `next.config.ts`: `metadataBase` is unset, so OG/Twitter image URLs resolve to `http://localhost:3000` (build warning).
- `package.json` `name` is still `nextjs-postgresql-template` (template leftover).
- `drizzle.config.json` hardcodes `postgresql://postgres:postgres@127.0.0.1:5432/app_db` instead of reading `DATABASE_URL`.
- `secrets.ts` falls back to `DATABASE_URL` as the encryption key, so `PROVIDER_ENCRYPTION_KEY` is optional despite `SECURITY.md` calling it required in production.
- `capacitor.config.ts` `cleartext` is derived from the server URL; `AndroidManifest.xml` sets `usesCleartextTraffic="false"` with `tools:replace`, and `network_security_config.xml` permits cleartext only for `127.0.0.1`/`localhost` — correct, but the three places must stay in sync.
- `release-prod.yml` computes `VERSION_CODE = MAJOR*10000 + MINOR*100 + PATCH`, which breaks for `MAJOR ≥ 10` or `PATCH ≥ 100`.
- `ConnectorBrowseScreen`'s `useMemo` dependency array omits `DIRECTORY_CATALOG`, so the list can render stale results after the registry loads.
- `LocalAgent.kt` `run_checks` reports missing paths with `"$it"` (works, but opaque).
- `ChatView`/`workspace` `busy` state does not distinguish "awaiting approval" from "running", so the composer is disabled during approvals (by design) but the polling loop also stops, relying on the resolve call to refresh.

---

## 6. Repository hygiene

### 6.1 Committed build/scratch artifacts
Tracked in git and not ignored:

| File | Size | Issue |
|---|---|---|
| `tsconfig.tsbuildinfo` | 227 KB | TypeScript incremental cache — a build artifact |
| `pr29.json`, `pr29api.json` | ~46 KB | GitHub PR/API dumps, unrelated to the product |
| `impeccable-audit-initial.md`, `impeccable-audit-final.md`, `impeccable-polish-verification.md` | ~18 KB | One-off audit reports at the repo root |
| `reverse-api-engineer/` | — | Empty tracked entry |

`.gitignore` covers `.env`, keystores, `out/`, `.next/`, `node_modules/`, but not `*.tsbuildinfo`.

### 6.2 Documentation drift
- `CONTRIBUTING.md` tells contributors to copy `.env.example` (does not exist), put tests in `tests/` (actual: `__tests__/`), use `.github/workflows/release.yml` (actual: `release-prod.yml`), and use JDK 17 (CI uses 21).
- `CONTRIBUTING.md` says pushing a `v*` tag triggers the release workflow; `agents.md` contains an explicit incident post-mortem saying it does **not**.
- `public/ANDROID.md` is a near-duplicate of the root `ANDROID.md` — two copies to keep in sync.
- `README.md` lists "Plugins: StatusBar, Haptics, Preferences, AppLock" — the Java/Kotlin plugins do exist, but the JS-side app-lock path depends on `isEmbeddedLocalOrigin()` in places and on a native plugin that is only registered in `MainActivity`.

### 6.3 Dead / duplicated code
- `src/lib/mcp-services.ts` + `src/lib/mcp-error-types.ts` (see C4).
- `McpServerDTO`/`McpTool` defined in both `src/lib/types.ts` and `mcp-services.ts`.
- `ConnectorBrowseScreen` renders `<NativeSheet open={false} title="Connecting via OAuth">` — permanently hidden dead UI.
- `scripts/pre-workflow-check.js` (see M3).

### 6.4 Lint suppression
See M5.

---

## 7. What is done well

- **Backup crypto** (`BackupCrypto.kt`): AES-256-GCM, PBKDF2 with a bounded iteration count, versioned envelope, constant-size header parsing, strict size caps, and a single uniform "wrong passphrase or corrupt backup" error. This is production-grade.
- **Backup durability** (`BackupManager.kt`): temp-write → read-back decrypt-verify → rotate active/prev, with rollback, plus a staged-file + `restoreInProgress` marker and startup re-apply for process death mid-restore. The `fullClearBackupAction` truthfully distinguishes "deleted", "failed, nothing cleared", and "unknown, may remain".
- **Secret handling**: server-side AES-256-GCM with versioned envelopes, last-four hints only in DTOs, and credential redaction in provider/connector error paths.
- **Path safety**: `cleanPath`/`safePath`/`safeLocalPath` reject absolute paths, `..`, and NUL consistently across web and Kotlin.
- **Web-tool SSRF hardening** (`web-tools.ts`) with manual redirect validation — the right idea, just not applied everywhere (C2).
- **Provider resilience**: temperature/reasoning-param fallbacks, bounded retries, token accounting, and image-trimming for context reuse.
- **Build pipeline**: `build:static` safely moves the API layer aside and verifies `out/`; both static and dynamic builds pass cleanly.

---

## 8. Recommended remediation order

1. **Add authentication** to the API (or enforce private-network-only deployment) — C1.
2. **Apply private-host filtering** to provider/connector URLs — C2.
3. **Fix or remove the connector OAuth flow** — C3.
4. **Remove the dead MCP UI/modules** — C4.
5. **Make `agent/stop` actually cancel** the run (web + Kotlin) — C5.
6. **Return JSON 404 for unknown local `/api/*` routes** — M1.
7. **Replace tautological tests** with route/integration tests; add tests for the agent loop and connectors — M2.
8. **Delete or repair `pre-workflow-check.js`** and turn CI `continue-on-error` flags off — M3/M4.
9. **Reduce lint suppression** and fix the hook-dependency issues it hides — M5.
10. **Use `apiFetch` everywhere** and add body-size limits — M6/M7.
11. **Clean the repo**: gitignore `*.tsbuildinfo`, remove `pr29*.json`, the `impeccable-*.md` reports and the empty `reverse-api-engineer/` entry; reconcile CONTRIBUTING with reality — §6.
12. **Fix the Android lifecycle nits** (main-thread `runBlocking`, null `getActivity()`, destructive migration) — M10.

---

*This audit is a static-and-runtime review of the current checkout. It does not claim that an APK was built, that an emulator/device test was run, or that any external backend, provider, CodeSandbox, or OAuth server was exercised.*

---

## 9. Remediation status (implemented after this audit)

All items in §8 were implemented on branch `arena/a9a9fb77-pocketcode`:

- **C1 (auth):** `src/lib/api-auth.ts` + `src/proxy.ts` — token auth when `API_AUTH_TOKEN` is set, production fail-closed unless `ALLOW_UNAUTHENTICATED_API=1`, 503 for misconfiguration, 401 otherwise; expensive POSTs rate-limited; `/api/health` reports auth state; the client stores its token and uses authenticated `apiFetch` everywhere.
- **C2 (SSRF):** shared `src/lib/url-security.ts` policy applied to provider/provider-models/web-tools/connectors/OAuth discovery, with manual re-validated redirects and cross-origin credential stripping.
- **C3 (OAuth UI):** rewritten against the real `/api/connectors/oauth` `action:"start"|"complete"` contract; PKCE verifier/client/token endpoint/redirect URI are persisted through the flow and pasted codes or callback URLs are parsed.
- **C4 (dead MCP UI):** removed; `CustomConnectorSheet` no longer prefills stored tokens, and the catalog uses the real `url` field.
- **C5 (stop):** real cancellation (`src/lib/run-cancellation.ts` on web, in-process registry + OkHttp call cancellation in Kotlin) wired through drive/resolve/retry, web tools, and connector RPC via `AbortSignal`/`signalWithTimeout`.
- **M1 (JSON 404):** catch-all `/api/[...notfound]` route on web; the embedded Android server returns JSON 404 for unknown `/api/*` instead of SPA HTML.
- **M2 (tests):** tautological tests replaced; 22 files / 206 tests cover URL security, API auth, run cancellation, HTTP body bounds, routes, and seed logic.
- **M3/M4 (CI):** `scripts/pre-workflow-check.js` rewritten with real checks; gating `continue-on-error` removed from workflows.
- **M5 (lint):** all component ignores removed from `eslint.config.mjs`; the previously suppressed files are lint-clean.
- **M6/M7 (client/body limits):** bounded `readJsonBody` in every API route; files POST validates the 1 MB content cap on web and Android.
- **Hygiene (§6):** tracked junk untracked and ignored, `drizzle.config.ts` is env-based, `.env.example` added, `metadataBase` set, package renamed to `pocketcode`, docs synced.
- **Android parity:** `POST /agent/stop`, `POST /agent/retry`, `GET /connectors/catalog`, `POST /connectors/oauth` (discovery + PKCE + code exchange), real connector discovery in `POST /connectors/test`, real `POST /memories/generate`, reasoning-mode parameters with provider fallbacks, image attachments, connector tools in the agent loop, `AppLockPlugin` null-activity guard, and IO-dispatcher backup recovery at startup.

Verified locally: `tsc --noEmit`, `eslint .`, Vitest (206 passing), `next build`, and `build:static` all pass. The Android changes were additionally verified by dispatching the `build-apk.yml` workflow on this branch: Kotlin and Java compile cleanly and the debug APK builds successfully (run `53182114827`).

Residual risks: the SSRF policy validates literal hosts and redirect hops but does not defend against DNS rebinding; production deployments should still run behind a trusted network boundary or set `API_AUTH_TOKEN`.
