# PocketCode

A Capacitor Android app with Next.js 16, Drizzle ORM, and full native Android target.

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
| `appName` | `Pocket Harness` | App display name |
| `webDir` | `public` | Static web assets directory |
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

1. Ensure PostgreSQL is reachable by the Next.js server
2. Leave `CAPACITOR_SERVER_URL` unset for emulator (`http://10.0.2.2:3000/workspace`)
3. Open `android/` in Android Studio, sync Gradle, then run on emulator/device
4. For physical devices, set `CAPACITOR_SERVER_URL` to an HTTPS URL

## 🏷️ Release Configuration

```sh
CAPACITOR_SERVER_URL=https://your-deployment.example/workspace npx cap sync android
npx cap open android
```

Set a strong `PROVIDER_ENCRYPTION_KEY` in the backend environment, configure release signing in Android Studio, and build an app bundle or APK.

## 🛡️ Security

- API keys are encrypted via `apiKeyEncrypted` in the providers table
- Cleartext only enabled for development (`server.cleartext: true`)
- HTTPS required for release and camera/microphone capture
- Biometric app lock uses AndroidX BiometricPrompt with device-credential fallback

## 🤝 Providers

Supports Anthropic Messages and OpenAI-compatible Chat Completions APIs. Custom provider URLs (e.g., `127.0.0.1:11434`) refer to the backend host, not the Android device.

## 📄 License

MIT