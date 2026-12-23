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

## 🛡️ Security

- API keys are encrypted via `apiKeyEncrypted` in the providers table
- Cleartext only enabled for development (`server.cleartext: true`)
- HTTPS required for release and camera/microphone capture
- Biometric app lock uses AndroidX BiometricPrompt with device-credential fallback

## 🤝 Providers

Supports Anthropic Messages and OpenAI-compatible Chat Completions APIs. Custom provider URLs (e.g., `127.0.0.1:11434`) refer to the backend host, not the Android device.

## 📄 License

MIT