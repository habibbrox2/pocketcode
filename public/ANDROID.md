<!-- Synced copy of /ANDROID.md (repo root) for the static web bundle. Edit the root file and re-copy. -->

# Android shell

Pocket Harness includes a real Capacitor Android target in `android/`. The native activity hosts the Pocket Code workspace UI and enables Capacitor haptics, preferences, status-bar APIs, biometric app lock, and media permissions. Provider credentials and agent execution stay on the Next.js/PostgreSQL backend.

## Backend connection

The production APK bundles the interface and runs a native Kotlin **Ktor** local server at `http://127.0.0.1:4317` with **Room/SQLite** storage. The server serves the static UI and local API from the same loopback origin, so no remote backend or server URL setup is required. Cleartext traffic is permitted only for `127.0.0.1` and `localhost` through `network_security_config.xml`.

- **Local data:** providers, projects, files, sessions, runs, messages, approvals, preferences, and memories stay in on-device SQLite; provider API keys are encrypted with Android Keystore.
- **Providers:** presets include Anthropic, OpenAI, Gemini, OpenRouter, Groq, Mistral, DeepSeek, xAI, Together, Fireworks, Ollama, and LM Studio; remote model fetch and multi-model creation are supported.
- **CodeSandbox:** the Next.js backend includes the approval-gated CodeSandbox sandbox tool (`CSB_API_KEY` required). The embedded Kotlin server currently keeps CodeSandbox disabled.
- **Live reload:** set `CAPACITOR_SERVER_URL=https://your-host/workspace` before `npx cap sync android` to bypass the local server for development.

## Device backup and restore

The Android runtime app can persist its local data in a **passphrase-encrypted snapshot** (AES-256-GCM, PBKDF2-derived key) stored in a user-selected SAF folder — recommended `Documents/PocketCode`. The snapshot covers projects, files, providers (including API keys), connectors (including tokens), sessions, runs, messages, tool actions, memories, preferences, and device client preferences. Because it lives outside app-private storage, it survives uninstall/reinstall and OS **Clear data**. After a reinstall or OS Clear data, persisted SAF permissions and the Android Keystore key are gone, so restore requires re-picking the backup folder and entering the passphrase.

- **In-app controls (Privacy → Device backup):** Set up backup (folder picker + passphrase, at least 8 characters), Back up now, Restore, Delete backup, and Clear all data.
- **Automatic backups:** While backup is enabled, changes are saved automatically to the snapshot (debounced) and the last-backup time is shown; if a backup fails, the last error is shown.
- **Size limit:** Snapshots larger than 25 MiB are rejected with "Backup too large." and the previous snapshot is kept intact.
- **Secrets:** Provider API keys and connector tokens are included only inside the encrypted snapshot and are re-encrypted with the restoring install's Keystore key on restore. The passphrase is never stored in the snapshot.

### Platform boundary for erasing data

- **OS Settings → Clear data** wipes all app-private data and revokes the app's SAF folder permission, but it **cannot** delete the snapshot file in the external folder — the file remains and can still be restored later by re-picking the folder and entering the passphrase. Fresh install after uninstall looks identical to the app (both are empty private state).
- **In-app Privacy → Device backup → Clear all data** attempts to delete the external snapshot first. If folder deletion fails (permission revoked or provider error), it aborts with "Could not delete the device backup, so nothing was cleared." and reports that the backup may remain. Only an explicit **"Clear device data only (backup file remains)"** fallback proceeds, and it truthfully reports that the external backup file remains and can still be restored.

## Live reload on emulator

For development you can bypass the bundled shell and load the remote site directly:

1. Start the Next.js production server on the host machine and ensure PostgreSQL is reachable by that server.
2. Set `CAPACITOR_SERVER_URL=http://10.0.2.2:3000/workspace` (emulator alias for host loopback) or an HTTPS deployment URL.
3. Run `npx cap sync android`, then open `android/` in Android Studio and run on the emulator/device.

Do not use `127.0.0.1` in a physical-device configuration: on Android it refers to the phone itself.

## Release configuration

```sh
NEXT_PUBLIC_API_BASE_URL=https://your-backend.example npm run build:static
npx cap sync android
npx cap open android
```

`build:static` handles the static export sequence: it moves `src/app/api` and `src/proxy.ts` aside, builds with `NEXT_STATIC_EXPORT=1`, verifies `out/`, and restores the moved files.

Set a strong `PROVIDER_ENCRYPTION_KEY` in the backend environment, put the backend behind authentication appropriate for your deployment, configure the release signing key in Android Studio, and build an app bundle or APK there. This repository does not claim that an APK, emulator run, or device test has already completed.

## Provider and MCP addresses

Model and MCP calls originate on the backend. A provider URL such as `127.0.0.1:11434` therefore refers to the backend host, not the Android device. Custom MCP services must implement `initialize`, `notifications/initialized`, `tools/list`, and `tools/call` using JSON-RPC 2.0 over streamable HTTP.

## Media and security

Camera and microphone permissions are requested only when dictation or video recording is used. Video notes stay in memory until downloaded. Biometric app lock uses AndroidX BiometricPrompt with device-credential fallback. Voice approval is unavailable while the device is locked.

No APK, emulator run, device test, shell command, Git operation, or compiler result is claimed by the web workspace. Build and device-test in Android Studio or CI.
