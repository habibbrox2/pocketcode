# PocketCode

![Pocket Code banner](public/banners/og-1200x630.png)

**Your provider. In your pocket.** — a real bundled Android app (Capacitor + Next.js 16) with native target, PWA, and FOSS signed releases.

## 📱 Overview

Pocket Harness includes a real Capacitor Android target. The native activity hosts the same Next.js workspace and enables Capacitor haptics and status-bar APIs. Provider credentials and agent execution stay on the Next.js/PostgreSQL backend.

## 🏗️ Architecture

- **Web:** Next.js 16 with React 19, TypeScript, Tailwind CSS
- **ORM:** Drizzle ORM with PostgreSQL
- **Native:** Capacitor Android (minSdk 24, targetSdk 36)
- **Plugins:** StatusBar, Haptics, Preferences, AppLock (BiometricPrompt)
- **Database:** Providers, projects, sessions, runs, messages, tool actions

## 📦 Quick Start

```bash
# Install dependencies
npm install

# Start development
npm run dev

# Android emulator
npx cap sync android
# Open in Android Studio and run

# Or use Capacitor CLI directly
npx cap android
```

## 🔧 Configuration

| Setting | Value | Description |
|---|---|---|
| `appId` | `app.pocketharness.claude` | Android package namespace |
| `appName` | `Pocket Code` | App display name |
| `webDir` | `out` | Static web assets directory copied by Capacitor |
| `minSdkVersion` | `24` | Android 7.0 (Nougat) |
| `targetSdkVersion` | `36` | Android 13+ |

## 📦 Available Scripts

| Script | Description |
|---|---|
| `npm run dev` | Start Next.js dev server |
| `npm run build` | Build Next.js production |
| `npm run start` | Start Next.js production server |
| `npm run lint` | Run ESLint |
| `npm run typecheck` | Type check with tsc |

## 📱 Android Development

The APK bundles the interface as a static export. The workspace data and provider calls still live in the Next.js/PostgreSQL backend, so the app must be pointed at a running backend:

- **On first launch:** enter the HTTPS backend address (for example `https://pocket.example.com`) and tap **Connect to server**. The app checks `GET /api/health` before saving the URL on the device. You can change it later from **More → App → Pocket Code server**.
- **Baked-in URL:** set `NEXT_PUBLIC_API_BASE_URL` before building the static export: `NEXT_PUBLIC_API_BASE_URL=https://pocket.example.com npm run build:static`. In CI, pass the `api_base_url` workflow input or set the repository variable `NEXT_PUBLIC_API_BASE_URL`.
- **Local shell build:** `npm run build:static` temporarily moves `src/app/api` and `src/proxy.ts` aside, builds the static bundle into `out/`, and restores them; then run `npx cap sync android`.
- **CORS:** backend API routes allow Capacitor's local origins (`https://localhost`, `http://localhost`, `capacitor://localhost`). Add other origins with the comma-separated `API_CORS_ORIGINS` environment variable.
- **Live reload:** set `CAPACITOR_SERVER_URL=https://your-host/workspace` before `npx cap sync android` to load the remote site directly instead of the bundled shell. HTTPS is required for release builds and reliable camera/microphone capture.

1. Ensure PostgreSQL is reachable by the Next.js server.
2. Start the backend and confirm `GET /api/health` returns `{"ok":true}`.
3. Open `android/` in Android Studio, sync Gradle, then run on an emulator or device.
4. Point the app at your backend URL on first launch (or bake `NEXT_PUBLIC_API_BASE_URL` into the build).

## AI Provider catalog

- Provider presets include Anthropic, OpenAI, Google Gemini, OpenRouter, Groq, Mistral, DeepSeek, xAI, Together AI, Fireworks AI, Ollama, and LM Studio, each with an icon badge.
- **Fetch models** calls `POST /api/providers/models` (OpenAI-compatible and Anthropic `/v1/models`) and fills the model picker.
- New providers can save multiple custom model IDs at once as separate selectable provider entries.

## CodeSandbox sandbox execution

Set `CSB_API_KEY` on the Next.js backend (create a token at https://codesandbox.io/t/api), then enable **Capabilities → CodeSandbox sandbox**. The agent receives an approval-gated `sandbox_run_command` tool that syncs project files into an isolated CodeSandbox VM, runs the command, returns exit code/output, and hibernates the sandbox when the run finishes or fails.

### Local CodeSandbox echo example

1. Create an API token at https://codesandbox.io/t/api (enable the SDK scopes).
2. Save it in a local `.env` file — never commit it:
   ```env
   CSB_API_KEY=your_codesandbox_token
   ```
3. Run the example:
   ```bash
   npm run example:codesandbox
   ```
   The script loads `.env` with `dotenv`, creates a CodeSandbox VM, runs `echo "Hello from CodeSandbox"`, prints the sandbox ID and output, then disconnects and disposes the client.

### Other build runtimes (Piston + Sandpack)

Beyond CodeSandbox, the agent gains **`run_code`** — single-file execution in 50+ languages on the free, keyless Piston API (approval-gated; enable under Capabilities → Remote code execution (Piston)) — and the Files tab gains an instant **Sandpack preview** for web projects (React/vanilla, saved files, no key or isolation headers needed). WebContainer/Pyodide were evaluated and deferred; rationale and limits: [`docs/RUNTIMES.md`](docs/RUNTIMES.md).

## Embedded Android local server

The Android app now runs a native Kotlin **Ktor** HTTP server bound to `127.0.0.1:4317` with a **Room/SQLite** database. It serves the bundled static UI and implements the workspace, provider, session, file, export, and agent APIs locally; provider model calls go directly from Kotlin. No remote backend is required.

## 🖥️ Runtime App Screens System

Pocket Harness includes a native-style screen navigation system with the following components:

- **MobileScreen types**: More, Projects, Connectors, Capabilities, Voice, App, Personalize, Memory, Privacy, Sharing, Licenses, About
- **ScreenHeader**: Consistent header with back button, title, and action buttons
- **NativeCard/NativeRow**: Card-based layout for settings and options
- **NativeSheet**: Modal sheets for forms and confirmations
- **NativeEmpty**: State representations for empty states
- **Screen navigation**: `onNavigate` function routes between screens using `MobileScreen` enum
- **Preferences management**: `onPreference` handles saving user settings (haptics, app lock, web search, memory, etc.)
- **Video recording**: Integrated via `VideoRecorder` component for dictation/voice features
- **Default Chat tab**: The runtime app always opens on the Chat tab on every launch, regardless of the previously used tab or settings.
- **Default chat mode — Assistant**: Chat opens in the general AI assistant mode (`direct`): a plain conversation with no tools, using the general-assistant system prompt. The **Fast** and **Reasoning** coding-agent modes remain one tap away in the mode switcher, and an explicitly chosen mode is remembered across launches. The same default applies to the web API and the embedded Android server when a request omits `mode`.
- **Jarvis voice assistant**: opt-in hands-free voice mode in chat — say “Hey Jarvis”, then ask. Everyday answers (time, date, joke, help, stop) run instantly on-device; other questions go to your provider in Assistant mode and replies are read aloud. Enable it in Voice settings, then tap the Jarvis button in the composer. Architecture, research, and limitations: [`docs/JARVIS.md`](docs/JARVIS.md).
- **Free tools & GitHub trending:** the Fast agent gained `github_trending`, `github_repo_info`, `github_readme`, and `github_releases` (keyless GitHub APIs), the Dashboard shows new repos rising this week, and Files search is now fuzzy (Fuse.js). See `docs/FREE-TOOLS.md`.
- **Context-aware suggestions**: Empty-chat suggestions adapt to the current project/session and recent device usage; the existing default suggestions are the fallback when no usable context or usage exists.
- **Device backup and restore**: Runtime app data is preserved across uninstall/reinstall as a passphrase-encrypted snapshot in a user-selected SAF folder, with Restore, Delete backup, and Clear all data in Privacy → Device backup. See [`ANDROID.md`](ANDROID.md#device-backup-and-restore) for the full platform boundary and limits.

### Screen Navigation Flow

```mermaid
flowchart TD
    A[App Screen] --> B[More Screen]
    B --> C[Personalize Screen]
    B --> D[Privacy Screen]
    B --> E[Sharing Screen]
    B --> F[About Screen]
    B --> G[Capabilities Screen]
    B --> H[Voice Screen]
    B --> I[App Screen] --> I1[Startup Settings]
    B --> I2[Security Settings]
    B --> I3[Native Integration]
```

### Available Screens

| Screen | Purpose |
|---|---|
| `App` | Startup settings, haptics, full screen toggle, app lock |
| `More` | Searchable list of all settings and information screens |
| `Personalize` | Global instructions, memory management, conversation context |
| `Capabilities` | Web tools, file editing, network egress, tool access |
| `Voice` | Voice mode, dictation, language, approvals |
| `Privacy` | Data privacy, region metadata, session management |
| `Sharing` | Export/share session transcripts and JSON |
| `About` | Version info, execution limitations, build instructions |
| `Licenses` | Open-source software attributions |

### Capacitor Integration

The screen system is shared between the Web PWA and Android native shell:

```sh
# Sync web assets to Android
npx cap sync android

# The same provider connections, sessions, files, and settings
# are used across both platforms
```

### UI component libraries (researched on GitHub, 2026)

Screen polish is built from the current trending React UI ecosystem,
installed the way each project prescribes (copy-style vendoring for
Magic UI, npm for shadcn/ui foundations — nothing heavyweight is pulled
in at runtime beyond `motion`):

- **Magic UI** ([magicuidesign/magicui](https://github.com/magicuidesign/magicui), ~25k★, MIT) — vendored in `src/components/magicui/`: `MagicCard` cursor-glow cards, `ShineBorder`, `SparklesText`, `Marquee`, plus the earlier `AuroraText`/`BlurFade`/`BorderBeam`/`NumberTicker`/`ShimmerButton`/`GridPattern`. See that folder's README for the per-component map.
- **shadcn/ui** ([shadcn-ui/ui](https://github.com/shadcn-ui/ui), ~132k★, MIT) — foundations installed from npm (`class-variance-authority`, `@radix-ui/react-slot`); `src/components/ui/button.tsx` follows the shadcn Button pattern with CVA variants themed to this app's CSS tokens, used for primary/ghost actions across landing, Runs, provider, server-setup, and settings screens.
- **React Bits** ([DavidHDev/react-bits](https://github.com/DavidHDev/react-bits), ~57k★) was evaluated for its `SpotlightCard`, but its MIT + Commons Clause license forbids redistributing the components — unsuitable to vendor into this open-source repo, so the equivalent Magic UI `MagicCard` is used instead.
- **HeroUI** (~31k★) was skipped: it would require re-theming every screen around its own design system, which conflicts with this app's shared native-screen styles in `globals.css`/`native-screens.css` (where the cross-screen polish — focus rings, press states, card elevation, icon chips — lives).


## 🛡️ Security

- API keys are encrypted via `apiKeyEncrypted` in the providers table
- Cleartext only enabled for development (`server.cleartext: true`)
- HTTPS required for release and camera/microphone capture
- Biometric app lock uses AndroidX BiometricPrompt with device-credential fallback

## 🤝 Providers

Supports Anthropic Messages and OpenAI-compatible Chat Completions APIs. Custom provider URLs (e.g., `127.0.0.1:11434`) refer to the backend host, not the Android device.

## 📄 License

MIT