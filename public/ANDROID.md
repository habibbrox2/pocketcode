# Pocket Harness Android setup

The `android/` directory is a real Capacitor Gradle target with App, Haptics, Preferences, StatusBar, biometric app-lock, and media-permission integration.

## Emulator

Run the Next.js/PostgreSQL backend on the host. With no `CAPACITOR_SERVER_URL`, the shell loads `http://10.0.2.2:3000/workspace`, the emulator alias for host loopback. Open `android/` in Android Studio, sync Gradle, and run the app.

## HTTPS deployment / physical device

Set `CAPACITOR_SERVER_URL=https://your-deployment.example/workspace` before `npx cap sync android`, then open Android Studio. HTTPS is required for release and for reliable camera/microphone capture. Configure `PROVIDER_ENCRYPTION_KEY`, appropriate backend authentication, and Android release signing.

## Provider and MCP addresses

Model and MCP calls originate on the backend. A provider URL such as `127.0.0.1:11434` therefore refers to the backend host, not the Android device. Custom MCP services must implement `initialize`, `notifications/initialized`, `tools/list`, and `tools/call` using JSON-RPC 2.0 over streamable HTTP.

## Media and security

Camera and microphone permissions are requested only when dictation or video recording is used. Video notes stay in memory until downloaded. Biometric app lock uses AndroidX BiometricPrompt with device-credential fallback. Voice approval is unavailable while the device is locked.

No APK, emulator run, device test, shell command, Git operation, or compiler result is claimed by the web workspace. Build and device-test in Android Studio or CI.
