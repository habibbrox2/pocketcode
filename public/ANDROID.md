# Pocket Code Android setup

The `android/` directory is a real Capacitor Gradle target with App, Haptics, Preferences, StatusBar, biometric app-lock, and media-permission integration.

The APK bundles the interface as a static export. On first launch, enter the HTTPS URL of your running Pocket Code backend (for example `https://pocket.example.com`). The app tests `GET /api/health`, saves the URL on the device, and can change it later from **More → App → Pocket Code server**. Alternatively bake the URL in at build time with `NEXT_PUBLIC_API_BASE_URL=https://pocket.example.com npm run build:static`, then run `npx cap sync android`. The `build:static` script handles the static export step, temporarily moving API routes and `src/proxy.ts` aside and restoring them afterwards.

Backend API routes allow Capacitor local origins via `src/proxy.ts`; add more comma-separated origins with `API_CORS_ORIGINS` if needed.

## HTTPS deployment / physical device

Set `NEXT_PUBLIC_API_BASE_URL=https://your-deployment.example` before building the static bundle, or enter the HTTPS server URL on first launch. For live-reload development you can instead set `CAPACITOR_SERVER_URL=https://your-deployment.example/workspace` before `npx cap sync android`. HTTPS is required for release and for reliable camera/microphone capture. Configure `PROVIDER_ENCRYPTION_KEY`, appropriate backend authentication, and Android release signing.

## Emulator development

Run the Next.js/PostgreSQL backend on the host. For live reload, set `CAPACITOR_SERVER_URL=http://10.0.2.2:3000/workspace` (the emulator alias for host loopback), run `npx cap sync android`, then open `android/` in Android Studio, sync Gradle, and run the app. For bundled-shell testing, keep the default config and enter a reachable HTTPS backend URL on first launch.

## Provider and MCP addresses

Model and MCP calls originate on the backend. A provider URL such as `127.0.0.1:11434` therefore refers to the backend host, not the Android device. Custom MCP services must implement `initialize`, `notifications/initialized`, `tools/list`, and `tools/call` using JSON-RPC 2.0 over streamable HTTP.

## Media and security

Camera and microphone permissions are requested only when dictation or video recording is used. Video notes stay in memory until downloaded. Biometric app lock uses AndroidX BiometricPrompt with device-credential fallback. Voice approval is unavailable while the device is locked.

No APK, emulator run, device test, shell command, Git operation, or compiler result is claimed by the web workspace. Build and device-test in Android Studio or CI.
