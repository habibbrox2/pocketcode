# Android shell

Pocket Harness includes a real Capacitor Android target in `android/`. The native activity hosts the same Next.js workspace and enables Capacitor haptics and status-bar APIs. Provider credentials and agent execution stay on the Next.js/PostgreSQL backend.

## Emulator development

1. Start the Next.js production server on the host machine and ensure PostgreSQL is reachable by that server.
2. Leave `CAPACITOR_SERVER_URL` unset to use `http://10.0.2.2:3000/workspace`, the Android emulator's alias for the host loopback interface.
3. Open `android/` in Android Studio, allow Gradle to sync, then run on an emulator.

For a physical device, set `CAPACITOR_SERVER_URL` to an HTTPS URL reachable by the device before syncing. Do not use `127.0.0.1` in a release configuration: on Android it refers to the phone itself.

## Release configuration

```sh
CAPACITOR_SERVER_URL=https://your-deployment.example/workspace npx cap sync android
npx cap open android
```

Set a strong `PROVIDER_ENCRYPTION_KEY` in the backend environment, put the backend behind authentication appropriate for your deployment, configure the release signing key in Android Studio, and build an app bundle or APK there. This repository does not claim that an APK, emulator run, or device test has already completed.

The native target also includes AndroidX BiometricPrompt app lock, camera/microphone runtime permissions, and a local MediaRecorder video-note surface. Voice approval is deliberately unavailable while Android is locked. Media capture is most reliable over HTTPS.

The custom provider URL is independent of the app server URL. A local model at `127.0.0.1:11434` must be reachable from the **backend host**, because provider requests are made by server route handlers rather than the Android WebView.
