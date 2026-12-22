# 📱 Android Quick Reference

PocketCode Android development quick reference card.

## 🔧 Environment Setup

| Variable | Value/Example | Description |
|---|---|---|
| `MIN_SDK` | `24` | Android 7.0 (Nougat) |
| `TARGET_SDK` | `36` | Android 13+ |
| `NEXT_PORT` | `3000` | Development server port |
| `CAP_DEFAULT_URL` | `http://10.0.2.2:3000/workspace` | Emulator loopback |
| `CAP_PROD_URL` | `https://your-deployment.example/workspace` | Production HTTPS URL |

## 🚀 Development Commands

| Command | Description |
|---|---|
| `npm run dev` | Start Next.js dev server (http://localhost:3000) |
| `npm run build` | Build Next.js production site |
| `npm start` | Start Next.js production server |
| `npm run typecheck` | Run TypeScript compiler |
| `npm run lint` | Run ESLint |
| `npm test` | Run test suite |
| `npx cap sync android` | Sync web assets to Android project |
| `npx cap add android` | Add Android platform (if needed) |
| `cd android && ./gradlew assembleDebug` | Build debug APK |
| `cd android && ./gradlew bundleRelease` | Build app bundle |
| `cd android && ./gradlew assembleRelease` | Build release APK |

## 📱 Emulator Configuration

| Setting | Value | Notes |
|---|---|---|
| **AVD System Image** | `android-36` or `android-37.0` | Match targetSdkVersion |
| **Network** | `3G` or `Ethernet` | Default works fine |
| **Host Loopback** | `10.0.2.2` | Android's alias for host machine |
| **App URL** | `http://10.0.2.2:3000/workspace` | Default dev server URL |
| **Production URL** | `https://your-deployment.example/workspace` | Set CAPACITOR_SERVER_URL |

### Emulator Quick Start

```bash
# 1. Start Next.js dev server
npm run dev

# 2. Sync Capacitor assets
npx cap sync android

# 3. Find AVD name
emulator -list-avds

# 4. Launch AVD and wait for home screen
emulator -avd <avd-name> -netfast -read-only system.img

# 5. App should auto-launch or open via:
#    adb shell am start -n app.pocketharness.claude/.MainActivity
```

## 📦 Physical Device Setup

| Step | Action |
|---|---|
| **1. Enable USB debugging** | Settings → Developer options → USB debugging |
| **2. Connect via USB** | `adb devices` should list the device |
| **3. Set HTTPS URL** | `export CAPACITOR_SERVER_URL=https://your-deployment.example/workspace` |
| **4. Sync assets** | `npx cap sync android` |
| **5. Build and install** | `cd android && ./gradlew installDebug` |
| **6. Grant permissions** | Camera, Microphone, Storage as prompted |

### Physical Device Notes

- **Do NOT use `127.0.0.1`** - on Android, this refers to the phone itself
- **Always use HTTPS** for release configuration
- **Device must trust** your development TLS certificate (if using custom HTTPS)
- **Permission prompts** appear first time camera/microphone is used

## 📋 API Endpoints Reference

| Endpoint | Method | Description |
|---|---|---|
| `/api/projects` | GET/POST | List or create projects |
| `/api/projects/[id]` | GET/PUT/DELETE | Project by ID |
| `/api/providers` | GET/POST | List or create providers |
| `/api/providers/[id]` | GET/PUT/DELETE | Provider by ID |
| `/api/sessions` | GET/POST | List or create sessions |
| `/api/sessions/[id]` | GET/PUT/DELETE | Session by ID |
| `/api/runs` | GET/POST | List or create runs |
| `/api/messages` | GET/POST | List or create messages |
| `/api/connectors` | GET/POST | List or create connectors |
| `/api/health` | GET | Health check |

## ⚠️ Common Issues

| Problem | Solution |
|---|---|
| **White screen on emulator** | Check `CAPACITOR_SERVER_URL` is set correctly |
| **Camera/mic not working** | Ensure permissions granted, check HTTPS for physical devices |
| **Gradle sync failed** | Delete `android/.gradle` and retry, or run `./gradlew clean` |
| **TypeScript errors** | Run `npm run typecheck`, fix type annotations |
| **Lint errors** | Run `npm run lint`, fix formatting issues |
| **Tests failing** | Check `npm test` output for specific assertions failures |
| **Build fails on device** | Verify `minSdkVersion`/`targetSdkVersion` match project config |

## 🔐 Security Checklist

- [ ] `PROVIDER_ENCRYPTION_KEY` set in production environment
- [ ] API keys stored as `apiKeyEncrypted` in database
- [ ] Cleartext only enabled for development (`server.cleartext: true`)
- [ ] HTTPS required for physical device camera/microphone
- [ ] No `127.0.0.1` in Android release configuration
- [ ] Biometric app lock configured with fallback
- [ ] Camera/microphone permissions requested at runtime

## 🛠️ Troubleshooting Commands

```bash
# Clean gradle cache
cd android
./gradlew clean

# Reset Capacitor sync
npx cap sync android --clear

# Reinstall app on emulator
adb shell pm uninstall app.pocketharness.claude
npx cap add android
npx cap sync android
npx cap run android

# Check device connection
adb devices
adb shell "settings get secure airplane_mode_on"

# View logcat for Android errors
adb logcat *:s *:e
```

## 📦 Build Outputs

| Output | Location | Description |
|---|---|---|
| **Debug APK** | `android/app/build/outputs/apk/debug/app-debug.apk` | For emulator/testing |
| **Release APK** | `android/app/build/outputs/apk/release/app-release.apk` | For store submission |
| **App Bundle** | `android/app/build/outputs/bundle/release/app-release.aab` | Preferred for Play Store |
| **Debug Signed APK** | Requires keystore config | For production publishing |

## 📱 App State Management

| State | Description |
|---|---|
| `idle` | App waiting for user action |
| `running` | Agent session in progress |
| `paused` | Session temporarily stopped |
| `completed` | Session finished successfully |
| `error` | Session encountered an error |

## 🎯 Quick Commands Cheat Sheet

```bash
# Full development cycle
npm run dev                    # Start backend
npx cap sync android           # Sync to Android
# (open android/ in Android Studio, run)

# Release preparation
export CAPACITOR_SERVER_URL=https://prod.example/workspace
npx cap sync android
cd android && ./gradlew bundleRelease

# New release via GitHub Actions
git tag v1.1.0
git push origin v1.1.0
# → Actions run → Release created
```