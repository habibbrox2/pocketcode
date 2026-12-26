## Summary

Follow-up fixes for the release asset pipeline:

- The PWA variant build overwrote `app-release.apk`, so all three APK assets were the PWA build. The signed FOSS build is now saved to `$RUNNER_TEMP/foss-release.apk` before the PWA build; FOSS and Android assets come from that saved build.
- Adds a guard that fails the release if the PWA APK is byte-identical to the FOSS APK (i.e. `APP_ID_OVERRIDE` didn't apply).
- Fixes the FOSS APK copy path: after `cd android`, the path must be `app/build/...`, not `android/app/build/...` (the previous attempt failed the build step with `cp: cannot stat`).

## Verification

- Full release re-run will confirm: FOSS/Android hash equal (same signed build by design), PWA hash different, and all 8 assets uploaded with sha256 files.