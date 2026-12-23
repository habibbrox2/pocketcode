# Android shell

Pocket Harness includes a real Capacitor Android target in `android/`. The native activity hosts the Pocket Code workspace UI and enables Capacitor haptics, preferences, status-bar APIs, biometric app lock, and media permissions. Provider credentials and agent execution stay on the Next.js/PostgreSQL backend.

## Backend connection

The production APK bundles the interface as a static export (`out/`), so API requests must go to a running Next.js backend:

- **First launch:** enter the HTTPS backend URL (for example `https://pocket.example.com`). The app verifies `GET /api/health`, saves the URL in Capacitor Preferences, and then loads the workspace.
- **Change later:** open **More → App → Pocket Code server**.
- **Baked-in build URL:** set `NEXT_PUBLIC_API_BASE_URL=https://pocket.example.com` when building, or use the `api_base_url` / `NEXT_PUBLIC_API_BASE_URL` repository variable in the GitHub workflows.
- **Cross-origin access:** the backend `src/proxy.ts` allows Capacitor origins (`https://localhost`, `http://localhost`, `capacitor://localhost`). Add comma-separated origins with `API_CORS_ORIGINS` if needed.

The app only accepts HTTPS server URLs on Android; the release manifest blocks cleartext traffic.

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
