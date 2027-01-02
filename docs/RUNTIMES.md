# Build runtimes

PocketCode's agent and Files view can build/run code in three runtimes.
All are free; only CodeSandbox needs an API key.

| Runtime | Where it runs | Tools / UI | Key needed | Best for |
| --- | --- | --- | --- | --- |
| **CodeSandbox SDK** | CodeSandbox VM (cloud) | `sandbox_run_command` agent tool (approval-gated) | `CSB_API_KEY` on the backend | Whole-project shell: `npm install`, `npm test`, multi-file builds. Project files are synced in; changes inside are ephemeral. |
| **Piston** | Public execution API (emkc.org) | `run_code` agent tool (approval-gated) | None | Running single-file programs in 50+ languages (Python, JS/TS, Go, Rust, Java, C/C++, Bash…) to verify logic instantly. No project filesystem — paste the whole program. |
| **Sandpack** | Browser iframe (CodeSandbox bundler) | Files → **Preview** button | None | Instant visual preview of web projects (React / React-TS / vanilla) from saved files, right inside the editor. |

Enable/disable Piston under **More → Capabilities → Remote code execution
(Piston)** (off by default; parity preference exists on Android too).
Sandpack preview needs no toggle — it appears automatically for web
projects in the Files tab.

## Privacy & etiquette

- `run_code` sends your code to the **public** emkc.org Piston instance.
  The approval preview says so explicitly, every run needs approval, and
  secrets must never be included. The instance is a shared community
  service — keep runs small and purposeful.
- Sandpack sends the saved project files to the CodeSandbox bundler
  (sandpack.codesandbox.io) to build the preview iframe.
- CodeSandbox syncs project files to an isolated VM under your own API key.

## Research notes (GitHub API, 2027-01-02)

| Repo | ★ | License | Verdict |
| --- | --- | --- | --- |
| engineer-man/piston | 2,853 | MIT | **Adopted** — free public API, 50+ languages, no key. |
| codesandbox/sandpack (`@codesandbox/sandpack-client`) | 6,283 | Apache-2.0 | **Adopted** — client-side bundler iframe; works without cross-origin isolation, incl. Android WebView. |
| codesandbox SDK (existing) | — | MIT SDK | Kept — only runtime here with a real project filesystem/shell. |
| stackblitz/webcontainer-core (`@webcontainer/api`) | 4,666 | MIT (npm) | **Evaluated, not adopted** — full Node.js/npm in-browser is compelling, but WebContainers require cross-origin isolation (COOP/COEP + SharedArrayBuffer), which the static export and Android WebView can't guarantee, and StackBlitz's usage terms restrict commercial use beyond the npm license metadata. Revisit if PocketCode ships a hosted deployment with isolation headers. |
| pyodide/pyodide | 15,008 | MPL-2.0 | **Evaluated, not adopted** — Python already runs via Piston; a ~10 MB WASM download is a poor fit for mobile WebView. |
| wasmerio/wasmer | 21,350 | MIT | Server/native sandbox runtime — not embeddable in this stack. |

## Limits

- Piston: single file, ~20k chars of code, no filesystem/network beyond
  stdin; compile+run may take seconds on the shared instance.
- Sandpack preview: saved files only (save before previewing), ≤100 files,
  templates are CRA-style for React and static for vanilla; projects with
  custom bundlers/dev-server-only setups may fail to preview (the panel
  says so) — use CodeSandbox commands for those.
- Android: `run_code` and `sandbox_run_command` are server-side agent
  tools (Next.js backend); the Android local agent doesn't expose them.
  Sandpack preview works in the WebView wherever the UI runs.
