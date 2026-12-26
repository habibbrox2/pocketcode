# Android Runtime Device Backup Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Persist all Android runtime app data (projects, files, providers incl. API keys, connectors incl. tokens, sessions/runs/messages/tool actions, memories, preferences, device client preferences) in a passphrase-encrypted snapshot in a user-chosen SAF folder, restore it after reinstall, and provide truthful in-app full erase.

**Architecture:** Pure Kotlin backup crypto/envelope and payload codecs live in `backup/BackupCrypto.kt` and `backup/BackupPayload.kt`. `backup/BackupRuntime.kt` provides the shared write gate, maintenance mode, and debounced sync scheduling; `backup/BackupManager.kt` handles Room snapshots, SAF document I/O, Keystore-wrapped passphrase keys, restore staging/recovery, and clearing. A native Capacitor plugin (`DeviceBackupPlugin`) exposes operations over the Capacitor bridge only. React UI calls the wrapper in `src/lib/device-backup.ts` and renders backup controls in Privacy, the empty workspace screen, and a one-time setup prompt.

**Tech Stack:** Kotlin, Room, Android SAF (`ACTION_OPEN_DOCUMENT_TREE`), AES-256-GCM + PBKDF2, Capacitor plugin bridge, React/TypeScript, Vitest, JUnit4.

**Spec:** `docs/superpowers/specs/2026-12-26-runtime-default-chat-suggestions-device-backup-design.md`

## Global Constraints

- All backup operations are exposed only through the native `DeviceBackup` Capacitor plugin over the Capacitor bridge. Do not add backup routes to Ktor/HTTP; folder URIs and passphrases never cross loopback HTTP. The plugin only uses SAF URIs it obtained itself.
- Backup UI appears only when `Capacitor.isNativePlatform() && isEmbeddedLocalOrigin() && Capacitor.isPluginAvailable("DeviceBackup")`. Remote/web mode is unchanged.
- Backup folder is user-selected via SAF tree picker with persistable read/write permission; snapshot files are `pocketcode-backup.pcb` plus fallback `pocketcode-backup.prev.pcb`, written through temp/verify/rotate.
- Snapshot payload JSON contains: version, createdAt, appVersion, all Room records, provider API keys and connector tokens (decrypted at snapshot time, re-encrypted with the restoring install's `SecretBox`), and raw `CapacitorStorage` SharedPreferences entries. Exclude Keystore keys and `pocketcode_backup` prefs.
- Crypto: PBKDF2-HMAC-SHA256 (PBKDF2-HMAC-SHA1 fallback on API < 26), 16-byte random salt, 200,000 iterations, AES-256-GCM, 12-byte random nonce, max 25 MiB payload; wrong passphrase/corrupt backup must fail without modifying data.
- Passphrase min 8 chars; derived key is wrapped with `SecretBox` in private `SharedPreferences("pocketcode_backup")` for automatic backups during the install; restore re-wraps with the new install's Keystore key.
- Setup never overwrites an existing snapshot without `replaceExisting = true`. Clear all data aborts with "Could not delete the device backup, so nothing was cleared." if snapshot deletion fails; `deviceOnly` is an explicit fallback and must report `backupRemains`.
- Restore/clear are refused while a run is active (`session.status == "running"` or a run is `running`/`awaiting_approval`); maintenance mode blocks new agent runs and LocalStore writes; restore uses a private staged file + `restoreInProgress` marker with startup re-apply.
- Automatic sync is debounced (~2s, leading immediate for first change) with a persisted dirty marker, startup catch-up, `MainActivity.onStop` flush, and `requestSync` nudges from device preference writes. `BackupStatus` exposes `lastBackupAt` and `lastError`; UI shows last backup time, a "Back up now" action, and "Backup too large." errors.
- No staging, committing, pushing, or history changes unless explicitly requested. Preserve existing uncommitted files.
- PowerShell 5.1 baseline: run commands separately, no `&&`/`||`, check `$LASTEXITCODE` after native executables. Android Gradle commands run from `android/` with `.\gradlew.bat`.

## Review Focus

1. Fresh install with no SAF permission: app starts normally, no crash, no silent auto-restore; restore requires explicit folder picker.
2. Setup pointing at a folder with an existing snapshot: without `replaceExisting` it refuses; with a wrong passphrase or corrupt snapshot, local data stays untouched.
3. Clear all data when snapshot deletion fails (permission revoked/provider error) aborts before clearing anything; device-only fallback reports `backupRemains` truthfully.
4. Active run during restore/clear is rejected; no stale agent coroutine can write into restored data; process death mid-restore recovers from the staged payload on next start.
5. Workspace over 25 MiB fails with "Backup too large." keeping the previous snapshot; missing secrets/preferences on restore do not crash or leak plaintext.

---

### Task 1: Backup crypto and envelope codec (pure JVM)

**Files:**
- Create: `android/app/src/main/java/app/pocketharness/claude/backup/BackupCrypto.kt`
- Test: `android/app/src/test/java/app/pocketharness/claude/backup/BackupCryptoTest.kt`

**Interfaces:**
- Consumes: `javax.crypto`, `java.security.SecureRandom`, `kotlinx.serialization.json`.
- Produces:
  - `class BackupCryptoException(message: String) : Exception(message)`
  - `object BackupCrypto`:
    - `const val MAX_PAYLOAD_BYTES = 25 * 1024 * 1024`
    - `const val DEFAULT_ITERATIONS = 200_000`
    - `data class Header(val format: String, val version: Int, val kdf: String, val iterations: Int, val salt: ByteArray, val cipher: String, val nonce: ByteArray)`
    - `fun kdfAlgorithmForSdk(sdkInt: Int): String` (`"PBKDF2WithHmacSHA256"` for sdkInt >= 26, `"PBKDF2WithHmacSHA1"` otherwise)
    - `fun toHex(bytes: ByteArray): String`, `fun fromHex(hex: String): ByteArray`
    - `fun deriveKeyBytes(passphrase: CharArray, salt: ByteArray, iterations: Int, kdf: String): ByteArray`
    - `fun encrypt(payload: ByteArray, passphrase: CharArray, sdkInt: Int, iterations: Int = DEFAULT_ITERATIONS, maxBytes: Int = MAX_PAYLOAD_BYTES): ByteArray`
    - `fun decrypt(envelope: ByteArray, passphrase: CharArray): ByteArray`
    - `fun encryptWithKey(payload: ByteArray, key: ByteArray, kdf: String, iterations: Int, salt: ByteArray, maxBytes: Int = MAX_PAYLOAD_BYTES): ByteArray`
    - `fun decryptWithKey(envelope: ByteArray, key: ByteArray): ByteArray`
    - `fun parseHeader(envelope: ByteArray): Header`
- Envelope format: UTF-8 JSON header line terminated by `\n`, then raw ciphertext bytes. Header keys: `format` (`"pocketcode-backup"`), `version` (`1`), `kdf`, `iterations`, `salt` (hex), `cipher` (`"AES/GCM/NoPadding"`), `nonce` (hex). Plaintext payload is encoded JSON from Task 2.
- `encrypt` generates random 16-byte salt + 12-byte nonce and derives key from passphrase; `encryptWithKey` uses the provided key with random nonce and given salt/kdf/iterations. Both throw `BackupCryptoException("Backup too large.")` when `payload.size > maxBytes`. `decrypt*` throw `BackupCryptoException("Wrong passphrase or corrupt backup.")` for wrong passphrase, tampering, malformed/unsupported envelope, or cipher failures.

- [ ] **Step 1: Write the failing tests**

Create `android/app/src/test/java/app/pocketharness/claude/backup/BackupCryptoTest.kt` using JUnit4 (`org.junit.Test`, `org.junit.Assert.*`). Include tests named:
- `roundTripWithPassphrasePreservesBytes`: encrypt `"hello backup\nunicode ✓".toByteArray()`, passphrase `"correct horse".toCharArray()`, sdkInt 33, `iterations = 1000`; expect `decrypt` equals original.
- `roundTripWithDerivedKey`: derive key via `deriveKeyBytes`, `encryptWithKey`, then `decryptWithKey`; also verify `decrypt` with passphrase works on the same envelope.
- `headerRoundTripsMetadata`: `parseHeader` returns format/version/kdf/iterations/salt/nonce and `encrypt` twice yields different envelopes (random salt/nonce).
- `wrongPassphraseFailsWithoutReturningData`: decrypt with wrong passphrase throws `BackupCryptoException` whose message is `"Wrong passphrase or corrupt backup."`.
- `tamperedCiphertextFails`: flip last byte of envelope; decrypt throws `BackupCryptoException`.
- `unsupportedVersionFails`: modify `"version":1` header to `"version":99`; decrypt throws `BackupCryptoException`.
- `payloadOverLimitFails`: call `encrypt` with `maxBytes = 4` and a 5-byte payload; expect `BackupCryptoException` message `"Backup too large."`.
- `kdfSelectionMatchesSdk`: sdk 24 → `"PBKDF2WithHmacSHA1"`, sdk 26/36 → `"PBKDF2WithHmacSHA256"`.
- `hexRoundTrip`: `fromHex(toHex(bytes))` equals bytes.

- [ ] **Step 2: Run the test to verify it fails**

Run from `android/`: `.\gradlew.bat :app:testDebugUnitTest --tests "app.pocketharness.claude.backup.BackupCryptoTest"`
Expected: FAIL because the class does not exist.

- [ ] **Step 3: Implement `BackupCrypto.kt`**

Use pure JVM `javax.crypto.Cipher`, `SecretKeyFactory`, `SecretKeySpec`, `GCMParameterSpec(128, nonce)`, `SecureRandom`. Parse/build the header JSON with `kotlinx.serialization.json`. Catch crypto/parse exceptions in `decrypt*` and rethrow `BackupCryptoException("Wrong passphrase or corrupt backup.")`. Do not use `android.util.Base64` or other Android-only APIs in this file so JVM unit tests run directly.

- [ ] **Step 4: Run the tests to verify they pass**

Run from `android/`: `.\gradlew.bat :app:testDebugUnitTest --tests "app.pocketharness.claude.backup.BackupCryptoTest"`
Expected: BUILD SUCCESSFUL, all tests PASS.

- [ ] **Step 5: Record changes without committing**

Report files changed. Do not commit.

---

### Task 2: Backup payload codec and restore normalization (pure JVM)

**Files:**
- Create: `android/app/src/main/java/app/pocketharness/claude/backup/BackupPayload.kt`
- Create: `android/app/src/main/java/app/pocketharness/claude/backup/BackupValidation.kt`
- Test: `android/app/src/test/java/app/pocketharness/claude/backup/BackupPayloadTest.kt`
- Test: `android/app/src/test/java/app/pocketharness/claude/backup/BackupValidationTest.kt`

**Interfaces:**
- Consumes: `kotlinx.serialization.json`, existing `parseJsonObject` and `localJson` helpers from `app.pocketharness.claude.local` (pure Kotlin).
- Produces:
  - `class BackupPayloadException(message: String) : Exception(message)`
  - `data class BackupRecord(val kind: String, val id: String, val json: String, val updatedAt: Long)`
  - `data class DecodedBackup(val formatVersion: Int, val createdAt: String, val appVersion: String, val records: List<BackupRecord>, val providerSecrets: Map<String, String>, val connectorSecrets: Map<String, String>, val clientPreferences: Map<String, String>)`
  - `object BackupPayload`:
    - `const val FORMAT_VERSION = 1`
    - `fun encode(records: List<BackupRecord>, providerSecrets: Map<String, String>, connectorSecrets: Map<String, String>, clientPreferences: Map<String, String>, createdAt: String, appVersion: String): ByteArray`
    - `fun decode(payload: ByteArray): DecodedBackup`
    - `fun applySecrets(records: List<BackupRecord>, providerSecrets: Map<String, String>, connectorSecrets: Map<String, String>, encrypt: (String) -> String?): List<BackupRecord>`
    - `fun normalizeRestored(records: List<BackupRecord>, nowIso: String): List<BackupRecord>`
    - `fun hasActiveRuns(records: List<BackupRecord>): Boolean`
  - `object BackupValidation`: `const val MIN_PASSPHRASE_LENGTH = 8`; `fun validatePassphrase(passphrase: String?): String` throws `IllegalArgumentException("Backup passphrase must be at least 8 characters.")` when null/short, otherwise returns it unchanged (do not trim); `fun requireSetupAllowed(hasExistingBackup: Boolean, replaceExisting: Boolean)` throws `IllegalArgumentException("A backup already exists in this folder. Restore it or replace it explicitly.")` when `hasExistingBackup && !replaceExisting`.

**Behavior pinned:**
- JSON payload fields: `formatVersion`, `createdAt`, `appVersion`, `records` (array of `{kind,id,json,updatedAt}`), `providerSecrets` (object id→secret), `connectorSecrets` (object id→secret), `clientPreferences` (object key→raw value). `decode` rejects malformed JSON or `formatVersion != 1` with `BackupPayloadException("Unsupported backup format.")`.
- `applySecrets`: for `kind == "provider"` parse `json`; set `apiKeyEncrypted` to `JsonPrimitive(encrypt(secret))` when `providerSecrets[id]` is non-blank and `encrypt` returns non-blank, otherwise `JsonNull`. For `kind == "connector"` do the same for `tokenEncrypted` using `connectorSecrets[id]`. Other records unchanged. Return records with modified `json`, preserving kind/id/updatedAt.
- `normalizeRestored`: for `kind == "session"` with JSON status `"running"`, set status `"idle"`. For `kind == "run"` with JSON status `"running"`, set status `"failed"`, set `error` to existing non-blank error or `"Interrupted when backup was restored"`, and set `completedAt` to `nowIso`. Leave `awaiting_approval` and completed runs untouched.
- `hasActiveRuns`: true when any session record has status `"running"` or any run record has status `"running"` or `"awaiting_approval"`; malformed JSON is ignored.
- `BackupValidation.validatePassphrase` pins the 8-char minimum error message.

- [ ] **Step 1: Write the failing tests**

Create `BackupPayloadTest.kt` with tests:
- `encodeDecodeRoundTripsAllFields`: records (including unicode/escaped content), secrets maps, client prefs map, createdAt/appVersion round-trip exactly.
- `decodeRejectsUnsupportedVersionAndMalformedPayload`: unsupported version and `"not json"` both throw `BackupPayloadException("Unsupported backup format.")`.
- `applySecretsReencryptsProviderKeysAndConnectorTokens`: provider/connector records get `apiKeyEncrypted`/`tokenEncrypted` set via callback; missing/blank secret sets field to JSON null; non-secret records unchanged.
- `normalizeRestoredFixesRunningStateButKeepsAwaitingApproval`: running session → idle; running run → failed with error `"Interrupted when backup was restored"` and `completedAt = nowIso`; awaiting_approval run and status fields preserved.
- `detectsActiveRunsFromRecords`: running session, running run, and awaiting_approval run each make `hasActiveRuns` true; idle/completed records make it false.

Create `BackupValidationTest.kt` with tests: null/7-char passphrase throws `IllegalArgumentException` with `"Backup passphrase must be at least 8 characters."`; 8-char + Unicode/space passphrase is returned unchanged; existing backup without replace throws `"A backup already exists in this folder. Restore it or replace it explicitly."`; existing backup with replace and no existing backup both pass.

- [ ] **Step 2: Run the tests to verify they fail**

Run from `android/`: `.\gradlew.bat :app:testDebugUnitTest --tests "app.pocketharness.claude.backup.BackupPayloadTest" --tests "app.pocketharness.claude.backup.BackupValidationTest"`
Expected: FAIL because the classes do not exist.

- [ ] **Step 3: Implement `BackupPayload.kt` and `BackupValidation.kt`**

Follow the exact JSON fields and pinned behaviors above. Keep these files free of Android framework dependencies.

- [ ] **Step 4: Run the tests to verify they pass**

Run from `android/`: `.\gradlew.bat :app:testDebugUnitTest --tests "app.pocketharness.claude.backup.*"`
Expected: BUILD SUCCESSFUL, all backup unit tests PASS.

- [ ] **Step 5: Record changes without committing**

Report files changed. Do not commit.

---

### Task 3: Room DAO, LocalStore gate hooks, BackupRuntime, and BackupManager

**Files:**
- Modify: `android/app/src/main/java/app/pocketharness/claude/local/LocalDatabase.kt`
- Modify: `android/app/src/main/java/app/pocketharness/claude/local/LocalStore.kt`
- Modify: `android/app/src/main/java/app/pocketharness/claude/local/LocalAgent.kt`
- Modify: `android/app/src/main/java/app/pocketharness/claude/local/LocalServer.kt`
- Create: `android/app/src/main/java/app/pocketharness/claude/backup/BackupRuntime.kt`
- Create: `android/app/src/main/java/app/pocketharness/claude/backup/BackupManager.kt`

**Interfaces:**
- Consumes: `RecordEntity`, `RecordDao`, `LocalDatabase`, `LocalStore`, `SecretBox`, `parseJsonObject`, `localJson`, `BackupCrypto`, `BackupPayload`, `BackupValidation`.
- Produces:
  - DAO additions:
    - `@Query("SELECT * FROM records") suspend fun all(): List<RecordEntity>`
    - `@Query("DELETE FROM records") suspend fun clearAll()`
    - `@Insert(onConflict = OnConflictStrategy.REPLACE) suspend fun insertAll(records: List<RecordEntity>)`
  - `object BackupRuntime` (package `app.pocketharness.claude.backup`):
    - `fun init(context: Context): BackupManager`
    - `fun managerOrNull(): BackupManager?`
    - `suspend fun <T> mutate(block: suspend () -> T): T` — acquires the write gate, runs block, then calls `manager?.markDirtyAndSchedule()` on success.
    - `suspend fun <T> withGate(block: suspend () -> T): T`
    - `suspend fun <T> beginMaintenance(block: suspend () -> T): T` — sets `maintenanceActive = true`, acquires gate, runs block, resets flag in `finally`. Expose `@Volatile var maintenanceActive` or `fun assertNotMaintaining()`.
    - `fun assertNotMaintaining()` — throws `IllegalArgumentException("A data restore or clear is in progress. Try again in a moment.")` while maintenance is active.
    - `fun requestSync(immediate: Boolean = false)` and `fun flush()` delegating to the manager.
  - `BackupManager(context: Context)` data classes and methods:
    - `data class BackupStatus(val enabled: Boolean, val lastBackupAt: String?, val lastError: String?, val folderName: String?)`
    - `data class FolderInfo(val folderName: String, val hasExistingBackup: Boolean)`
    - `data class ClearResult(val cleared: Boolean, val backupRemains: Boolean)`
    - `fun status(): BackupStatus`
    - `fun inspectFolder(folderUri: Uri): FolderInfo`
    - `suspend fun setup(folderUri: Uri, passphrase: CharArray, replaceExisting: Boolean): BackupStatus`
    - `suspend fun snapshotNow(): BackupStatus`
    - `suspend fun restore(folderUri: Uri, passphrase: CharArray): BackupStatus`
    - `suspend fun deleteBackup(): BackupStatus`
    - `suspend fun clearAll(deviceOnly: Boolean): ClearResult`
    - `internal fun markDirtyAndSchedule()`, `fun requestSync(immediate: Boolean)`, `fun flush()`, `fun recoverIfNeeded()`

**Storage and behavior pinned:**
- Private config prefs `context.getSharedPreferences("pocketcode_backup", Context.MODE_PRIVATE)` keys: `enabled`, `folderUri`, `kdf`, `iterations`, `salt`, `wrappedKey`, `lastBackupAt`, `lastError`, `dirty`, `restoreInProgress`. Snapshot files in chosen SAF tree: `pocketcode-backup.pcb` (active), `pocketcode-backup.prev.pcb` (previous), `pocketcode-backup.tmp` (write temp).
- Build snapshot under `BackupRuntime.withGate` + Room `database.withTransaction { dao.all() }`; read raw `CapacitorStorage` SharedPreferences entries as `Map<String, String>`; decrypt provider `apiKeyEncrypted` and connector `tokenEncrypted` using `SecretBox.decrypt` (skip if blank) into `providerSecrets`/`connectorSecrets`; encode `BackupPayload` with `createdAt = nowIso()` and app version from `context.packageManager` (versionName fallback `"1.0"`); encrypt with `BackupCrypto.encryptWithKey` using unwrapped derived key, stored kdf/iterations/salt (unwrap with `SecretBox.decrypt(wrappedKey)` → `fromHex`). On oversize/crypto failure set `lastError` to message and keep dirty and previous snapshot.
- Snapshot write helper: create/write `pocketcode-backup.tmp` in tree via `DocumentsContract.createDocument` + `ContentResolver.openOutputStream(uri, "wt")`; read back and verify `BackupCrypto.decryptWithKey` succeeds; then delete old prev if present; rename active → prev (if active exists); rename tmp → active. If a `DocumentsContract.renameDocument` returns null/throws, fall back to copying bytes via streams into target documents. If any step fails before promotion, delete tmp if possible, keep active/prev intact, set `lastError`.
- `setup`: call `BackupValidation.validatePassphrase`; inspect folder; call `BackupValidation.requireSetupAllowed(existingBackup, replaceExisting)` (throws `"A backup already exists in this folder. Restore it or replace it explicitly."`); generate random 16-byte salt, `kdfAlgorithmForSdk(Build.VERSION.SDK_INT)`, `DEFAULT_ITERATIONS`, derive key; write initial snapshot first using the new parameters; only after successful write persist config (`enabled=true`, folderUri, kdf, iterations, salt hex, wrappedKey = `SecretBox.encrypt(toHex(key))`, lastBackupAt=nowIso, lastError=null, dirty=false). If write fails, do not alter prior config.
- `restore`: use `BackupRuntime.beginMaintenance`; first reject if `BackupPayload.hasActiveRuns(records)` is true with `IllegalArgumentException("Finish or stop the active run before restoring or clearing data.")`. Do not call `withGate`/`mutate` inside `beginMaintenance` (the mutex is non-reentrant). Locate active then prev snapshot (if neither exists throw `IllegalArgumentException("No backup found in this folder.")`). For each candidate in order try `BackupCrypto.decrypt(bytes, passphrase)` then `BackupPayload.decode`; first valid wins; if none valid throw `IllegalArgumentException("Wrong passphrase or corrupt backup.")` and modify nothing. Stage decrypted payload to `File(context.filesDir, "restore-staged.bin")`, set `restoreInProgress` marker in prefs, apply: write `clientPreferences` to `CapacitorStorage` (clear + putString raw strings), `normalizeRestored(records, nowIso)`, `applySecrets(..., SecretBox::encrypt)`, convert to `RecordEntity`, `database.withTransaction { dao.clearAll(); dao.insertAll(entities) }`, re-wrap derived key from `parseHeader(envelope)` params with passphrase and persist enabled config with chosen folderUri + `lastBackupAt` = decoded payload createdAt; clear `restoreInProgress`; delete staged file. Return status.
- `recoverIfNeeded()`: if `restoreInProgress` true and staged file exists, decode staged payload and re-apply prefs + DB transaction idempotently (without needing passphrase/config changes), then clear marker; if staged missing/corrupt, clear marker and set `lastError`.
- `requestSync(immediate)`: no-op if not enabled; set `dirty=true`; cancel previous debounce job and launch on a `CoroutineScope(SupervisorJob() + Dispatchers.IO)`; delay 2000ms unless `immediate`, then `snapshotNowInternal`; on success update `lastBackupAt`, clear `dirty`/`lastError`; on failure persist `lastError`. `snapshotNow()` runs synchronously (suspend) for manual action and returns status or throws readable error for oversized/failed writes. `flush()` calls `requestSync(immediate = true)`.
- `deleteBackup()`: delete active/prev/tmp documents in configured folder; if folder permission/delete fails throw `IllegalArgumentException("Could not delete the device backup.")`; on success clear all `pocketcode_backup` prefs (backup disabled) and return status.
- `clearAll(deviceOnly)`: use `beginMaintenance`; reject if active runs exist (same error). If `!deviceOnly`: if backup enabled/folder configured, delete snapshot documents; if deletion fails or folder permission is unavailable throw `IllegalArgumentException("Could not delete the device backup, so nothing was cleared.")` BEFORE clearing anything. Determine `backupRemains` for `deviceOnly`: true when a configured folder is present (if inspectable, check snapshot files exist; if inspection fails, treat as true). Then clear `CapacitorStorage` SharedPreferences, clear all Room records in a transaction, delete staged file, clear `pocketcode_backup` prefs (including config/wrapped key/salt/folder). Return `ClearResult(cleared = true, backupRemains = deviceOnly && hadBackup)`. For `deviceOnly = false` result is `(true, false)`.
- Integration:
  - `LocalStore`: wrap `put`, `delete`, `clear`, `clearSessions` bodies with `BackupRuntime.mutate { ... }`. Do not nest `mutate` calls: `updatePreferences` may still call `put` (single level), `preferences()` remains unlocked, `ensureSeed` calls `put` sequentially. Do not change other behavior. (Task 1 of the frontend plan already removed `defaultTab` from `defaultPreferences`/`updatePreferences`; keep that removal if not already done.)
  - `LocalAgentEngine.startRun` and `resolveActions`: call `BackupRuntime.assertNotMaintaining()` at the start.
  - `LocalServer.start`: call `BackupRuntime.init(appContext)` at the start before routes start (and before constructing/using `LocalStore`); `BackupRuntime.init` creates the manager, calls `recoverIfNeeded()` and schedules catch-up if enabled & dirty.

- [ ] **Step 1: Add DAO methods and gate hooks, then compile**

Implement the DAO additions, `BackupRuntime`, `BackupManager`, and the `LocalStore`/`LocalAgentEngine`/`LocalServer` integration above.

- [ ] **Step 2: Run Gradle unit tests and debug compile**

Run from `android/`: `.\gradlew.bat :app:testDebugUnitTest`
Expected: BUILD SUCCESSFUL, all Kotlin unit tests PASS.
Run from `android/`: `.\gradlew.bat :app:compileDebugKotlin :app:compileDebugJavaWithJavac`
Expected: BUILD SUCCESSFUL.

- [ ] **Step 3: Record changes without committing**

Report files changed; note any Gradle/SDK issues separately. Do not commit.

---

### Task 4: DeviceBackupPlugin, MainActivity registration, and lifecycle flush

**Files:**
- Create: `android/app/src/main/java/app/pocketharness/claude/DeviceBackupPlugin.kt`
- Modify: `android/app/src/main/java/app/pocketharness/claude/MainActivity.java`
- Test: `android/app/src/test/java/app/pocketharness/claude/backup/BackupValidationTest.kt` (extend if needed)

**Interfaces:**
- Consumes: `BackupRuntime`, `BackupManager`, `BackupValidation`, Capacitor `Plugin`, `PluginCall`, `PluginMethod`, `ActivityCallback`, `PluginMethod`, `startActivityForResult`.
- Produces plugin methods (name `"DeviceBackup"`):
  - `getStatus()` → `{ supported: true, enabled, lastBackupAt, lastError, folderName }`
  - `chooseFolder()` → opens `Intent.ACTION_OPEN_DOCUMENT_TREE` with read/write/persistable flags; on OK takes persistable URI permission and stores URI privately in the plugin; resolves `{ folderName, hasExistingBackup }`; on cancel rejects `"Folder selection was cancelled."`.
  - `setup({ passphrase: string, replaceExisting?: boolean })` → requires a previously chosen folder; validates passphrase via `BackupValidation`; calls `manager.setup(...)` on IO; resolves status object.
  - `restore({ passphrase: string })` → requires a chosen folder; calls `manager.restore(...)`; resolves status object.
  - `deleteBackup()` → calls `manager.deleteBackup()`; resolves status object.
  - `syncNow()` → calls `manager.snapshotNow()`; resolves status object.
  - `requestSync()` → calls `manager.requestSync()`; resolves `{ ok: true }`.
  - `clearAll({ deviceOnly?: boolean })` → calls `manager.clearAll(deviceOnly == true)`; resolves `{ cleared, backupRemains }`.
  - All rejections return readable error messages; resolve/reject on the main thread; suspend operations run on `Dispatchers.IO` with a plugin-owned `CoroutineScope(SupervisorJob() + Dispatchers.IO)` cancelled in `handleOnDestroy()`.
- Plugin never accepts raw folder URIs from JS; folder URI comes only from the SAF picker callback.

- [ ] **Step 1: Add passphrase validation test coverage (if not already in Task 2)**

Confirm `BackupValidationTest` covers valid/invalid passphrases and run it: `.\gradlew.bat :app:testDebugUnitTest --tests "app.pocketharness.claude.backup.BackupValidationTest"`
Expected: PASS.

- [ ] **Step 2: Implement `DeviceBackupPlugin.kt` and update `MainActivity.java`**

Implement the plugin methods and SAF flow above. In `MainActivity.java`:
- import and call `registerPlugin(DeviceBackupPlugin.class);` in `onCreate` (alongside existing registrations).
- override `onStop()`: call `super.onStop(); BackupRuntime.INSTANCE.flush();` (import `app.pocketharness.claude.backup.BackupRuntime`).

- [ ] **Step 3: Compile and run Android unit tests**

Run from `android/`: `.\gradlew.bat :app:testDebugUnitTest`
Expected: BUILD SUCCESSFUL.
Run from `android/`: `.\gradlew.bat :app:compileDebugKotlin :app:compileDebugJavaWithJavac`
Expected: BUILD SUCCESSFUL.

- [ ] **Step 4: Record changes without committing**

Report files changed. Do not commit.

---

### Task 5: Frontend backup bridge wrapper and sync nudges

**Files:**
- Create: `src/lib/device-backup.ts`
- Modify: `src/lib/client-preferences.ts`
- Modify: `src/lib/chat-selection.ts`
- Modify: `src/lib/suggestion-usage.ts`
- Test: `__tests__/device-backup.test.ts`

**Interfaces:**
- Consumes: `Capacitor`, `registerPlugin` from `@capacitor/core`; `isEmbeddedLocalOrigin` from `@/lib/api-client`.
- Produces:
  - `type BackupStatus = { supported: boolean; enabled: boolean; lastBackupAt: string | null; lastError: string | null; folderName: string | null }`
  - `type BackupFolderInfo = { folderName: string; hasExistingBackup: boolean }`
  - `type ClearAllResult = { cleared: boolean; backupRemains: boolean }`
  - `const MIN_BACKUP_PASSPHRASE_LENGTH = 8`
  - `validateBackupPassphrase(passphrase: string, confirmation?: string): string | null` (returns error message or null: short → `"Backup passphrase must be at least 8 characters."`; confirmation provided and different → `"Passphrases do not match."`)
  - `deviceBackupAvailable(): boolean` (`Capacitor.isNativePlatform() && isEmbeddedLocalOrigin() && Capacitor.isPluginAvailable("DeviceBackup")`)
  - `getDeviceBackupStatus(): Promise<BackupStatus | null>` (null if unavailable)
  - `chooseBackupFolder(): Promise<BackupFolderInfo>`
  - `setupDeviceBackup(passphrase: string, replaceExisting?: boolean): Promise<BackupStatus>`
  - `restoreFromDeviceBackup(passphrase: string): Promise<BackupStatus>`
  - `deleteDeviceBackup(): Promise<BackupStatus>`
  - `backupNow(): Promise<BackupStatus>`
  - `requestDeviceBackupSync(): Promise<void>` (no-op when unavailable; swallows sync errors)
  - `clearAllDeviceData(deviceOnly?: boolean): Promise<ClearAllResult>`
  - Every non-status operation rejects with `"Device backup is available only in the Android runtime app."` when unavailable; plugin errors surface as `Error(error.message)`.
- Sync nudges: after successful writes in `writeWorkspacePreferences`, `saveChatSelection`, and `saveSuggestionUsage`, call `void requestDeviceBackupSync()`. Do not await it or fail the original write.

- [ ] **Step 1: Write the failing tests**

Create `__tests__/device-backup.test.ts`:

```ts
import { afterEach, describe, expect, it, vi } from "vitest";

afterEach(() => {
  vi.unstubAllGlobals();
  vi.resetModules();
});

describe("backup passphrase validation", () => {
  it("requires at least 8 characters and matching confirmation", async () => {
    const mod = await import("@/lib/device-backup");
    expect(mod.validateBackupPassphrase("short")).toBe("Backup passphrase must be at least 8 characters.");
    expect(mod.validateBackupPassphrase("longenough", "different")).toBe("Passphrases do not match.");
    expect(mod.validateBackupPassphrase("longenough", "longenough")).toBeNull();
  });
});

describe("device backup bridge", () => {
  it("is unavailable outside the embedded native runtime", async () => {
    vi.doMock("@capacitor/core", () => ({
      Capacitor: { isNativePlatform: () => false, isPluginAvailable: () => false },
      registerPlugin: () => ({}),
    }));
    vi.doMock("@/lib/api-client", () => ({ isEmbeddedLocalOrigin: () => false }));
    const mod = await import("@/lib/device-backup");
    expect(mod.deviceBackupAvailable()).toBe(false);
    await expect(mod.getDeviceBackupStatus()).resolves.toBeNull();
    await expect(mod.chooseBackupFolder()).rejects.toThrow(/Android runtime app/i);
  });

  it("delegates to the native plugin when available", async () => {
    const plugin = {
      getStatus: vi.fn(async () => ({ supported: true, enabled: true, lastBackupAt: "now", lastError: null, folderName: "PocketCode" })),
      chooseFolder: vi.fn(async () => ({ folderName: "PocketCode", hasExistingBackup: false })),
      setup: vi.fn(async () => ({ supported: true, enabled: true, lastBackupAt: "now", lastError: null, folderName: "PocketCode" })),
      restore: vi.fn(async () => ({ supported: true, enabled: true, lastBackupAt: "now", lastError: null, folderName: "PocketCode" })),
      deleteBackup: vi.fn(async () => ({ supported: true, enabled: false, lastBackupAt: null, lastError: null, folderName: null })),
      syncNow: vi.fn(async () => ({ supported: true, enabled: true, lastBackupAt: "now", lastError: null, folderName: "PocketCode" })),
      requestSync: vi.fn(async () => ({ ok: true })),
      clearAll: vi.fn(async () => ({ cleared: true, backupRemains: false })),
    };
    vi.doMock("@capacitor/core", () => ({
      Capacitor: { isNativePlatform: () => true, isPluginAvailable: () => true },
      registerPlugin: () => plugin,
    }));
    vi.doMock("@/lib/api-client", () => ({ isEmbeddedLocalOrigin: () => true }));
    const mod = await import("@/lib/device-backup");
    expect(mod.deviceBackupAvailable()).toBe(true);
    await expect(mod.getDeviceBackupStatus()).resolves.toMatchObject({ enabled: true });
    await expect(mod.chooseBackupFolder()).resolves.toEqual({ folderName: "PocketCode", hasExistingBackup: false });
    await mod.setupDeviceBackup("longenough");
    expect(plugin.setup).toHaveBeenCalledWith({ passphrase: "longenough", replaceExisting: false });
    await mod.requestDeviceBackupSync();
    expect(plugin.requestSync).toHaveBeenCalled();
    await expect(mod.clearAllDeviceData(true)).resolves.toEqual({ cleared: true, backupRemains: false });
  });
});
```

- [ ] **Step 2: Run the test to verify it fails**

Run: `npx vitest run __tests__/device-backup.test.ts`
Expected: FAIL because `src/lib/device-backup.ts` does not exist.

- [ ] **Step 3: Implement `src/lib/device-backup.ts` and sync nudges**

Register `const NativeDeviceBackup = registerPlugin<DeviceBackupPlugin>("DeviceBackup")` and wrap each plugin call. Map plugin error messages to `Error` if needed while preserving messages (`throw error instanceof Error ? error : new Error(String(error))`). Use `setup({ passphrase, replaceExisting: Boolean(replaceExisting) })` so the test's call assertion holds. In `writeWorkspacePreferences`, `saveChatSelection`, and `saveSuggestionUsage`, call `void requestDeviceBackupSync()` after a successful write.

- [ ] **Step 4: Run tests and typecheck**

Run: `npx vitest run __tests__/device-backup.test.ts`
Expected: PASS.
Run: `npm run typecheck`
Expected: exit code 0.

- [ ] **Step 5: Record changes without committing**

Report files changed. Do not commit.

---

### Task 6: Backup UI — Privacy card, empty-workspace restore, and first-run prompt

**Files:**
- Create: `src/lib/device-backup-flow.ts`
- Create: `src/components/device-backup.tsx`
- Modify: `src/components/settings-screens.tsx`
- Modify: `src/components/workspace.tsx`
- Test: `__tests__/device-backup-flow.test.ts`

**Interfaces:**
- Consumes: `device-backup.ts` wrapper functions and types, `readDeviceValue`/`writeDeviceValue`, existing `NativeCard`, `NativeRow`, `NativeSectionLabel`, `NativeSheet`, icons from `lucide-react`.
- Produces:
  - `device-backup-flow.ts`:
    - `type BackupFlowIntent = "setup" | "restore"`
    - `type BackupFlowStep = "passphrase-new" | "passphrase-restore" | "choose-existing" | "error-no-backup"`
    - `nextBackupStep(intent, hasExistingBackup): BackupFlowStep`:
      - setup + false → `passphrase-new`
      - setup + true → `choose-existing`
      - restore + true → `passphrase-restore`
      - restore + false → `error-no-backup`
  - `src/components/device-backup.tsx` exports:
    - `DeviceBackupCard({ notify, hasActiveRun }: { notify: (message: string, error?: boolean) => void; hasActiveRun: boolean }): JSX.Element | null` — returns null when `!deviceBackupAvailable()`. Displays status (enabled/disabled, last backup time, folder name, last error) and actions: Set up device backup (folder picker → existing-backup choice if needed → passphrase new with confirmation → `setupDeviceBackup`), Restore from backup (folder picker → passphrase restore → `restoreFromDeviceBackup`), Back up now (`backupNow`), Delete backup (`deleteDeviceBackup`), Clear all data (typed `CLEAR ALL` confirmation sheet → `clearAllDeviceData(false)`). On restore/clear success: `try { window.localStorage.clear(); } catch {}` and `window.location.reload()` (restore should reload too). If clear throws, show the error and an explicit secondary action "Clear device data only (backup file remains)" calling `clearAllDeviceData(true)`; after device-only success reload and explain before reload if possible. Disable restore/clear when `hasActiveRun` and show "Finish or stop the active run first.".
    - `RestoreBackupAction({ notify }: { notify: (message: string, error?: boolean) => void }): JSX.Element | null` — returns null when unavailable; renders a visible `Restore from backup` button and the folder picker/passphrase restore sheets; on success reload, errors via notify.
    - `BackupSetupPrompt({ notify, shouldOffer }: { notify: (message: string, error?: boolean) => void; shouldOffer: boolean }): JSX.Element | null` — returns null when unavailable, `!shouldOffer`, status is enabled, or device value `pocketcode:backup-prompted-v1` is set. Shows a `NativeSheet` titled "Keep your data across reinstalls" with `Set up backup` (runs setup flow) and `Not now` (writes `pocketcode:backup-prompted-v1` = `"1"` via `writeDeviceValue`, closes).
- PrivacyScreen (`settings-screens.tsx`): compute `hasActiveRun` from `props.data.activeSession` (`status === "running"`, pending actions length > 0, or any run status `running`/`awaiting_approval`) plus `props.data.sessions.some((item) => item.status === "running")`; render `<NativeSectionLabel>Device backup</NativeSectionLabel><DeviceBackupCard notify={props.notify} hasActiveRun={hasActiveRun} />` in the Privacy screen scroll area.
- Workspace (`workspace.tsx`):
  - In the `data && !project` empty workspace card, render `<RestoreBackupAction notify={notify} />` under the create/provider buttons.
  - In the main workspace render, add `<BackupSetupPrompt notify={notify} shouldOffer={Boolean(data.projects.length || data.providers.length)} />` outside the main grid (only when `!locked && !providerOpen`; avoid showing it over the lock screen).
- UI accessibility: every icon-only button has `aria-label` and every input/textarea with placeholder has `aria-label` (the existing `__tests__/a11y.test.ts` scans all component files). Use existing Native classes (`native-sheet-copy`, `native-text-input`, `native-danger-solid`, `native-black-button`, `native-card`, `native-row`) and existing patterns from the session-delete sheet.

- [ ] **Step 1: Write the failing flow test**

Create `__tests__/device-backup-flow.test.ts`:

```ts
import { describe, expect, it } from "vitest";
import { nextBackupStep } from "@/lib/device-backup-flow";

describe("backup flow decisions", () => {
  it("asks for a new passphrase when the folder has no backup", () => {
    expect(nextBackupStep("setup", false)).toBe("passphrase-new");
    expect(nextBackupStep("restore", false)).toBe("error-no-backup");
  });
  it("never overwrites an existing backup implicitly", () => {
    expect(nextBackupStep("setup", true)).toBe("choose-existing");
    expect(nextBackupStep("restore", true)).toBe("passphrase-restore");
  });
});
```

- [ ] **Step 2: Run the test to verify it fails**

Run: `npx vitest run __tests__/device-backup-flow.test.ts`
Expected: FAIL because `src/lib/device-backup-flow.ts` does not exist.

- [ ] **Step 3: Implement the flow helper and backup UI components**

Create `device-backup-flow.ts`, `device-backup.tsx`, and integrate into `settings-screens.tsx` and `workspace.tsx` as specified. Ensure setup flow handles existing backup by offering explicit **Restore existing backup** (switches to restore passphrase) or **Replace with a new backup** (passes `replaceExisting = true` to `setupDeviceBackup`), and never calls setup with `replaceExisting` unless the user chose Replace. Ensure passphrase inputs are `type="password"`, include confirmation on new passphrase, and call `validateBackupPassphrase` before plugin calls.

- [ ] **Step 4: Run frontend verification**

Run: `npx vitest run __tests__/device-backup-flow.test.ts __tests__/device-backup.test.ts __tests__/a11y.test.ts`
Expected: PASS.
Run: `npm run typecheck`
Expected: exit code 0.
Run: `npm test`
Expected: PASS.

- [ ] **Step 5: Record changes without committing**

Report files changed. Do not commit.

---

### Task 7: Documentation and full verification

**Files:**
- Modify: `README.md`
- Modify: `ANDROID.md`

- [ ] **Step 1: Update docs**

In `ANDROID.md`, add a "Device backup and restore" section documenting:
- Local data is backed up as a passphrase-encrypted snapshot in a user-selected SAF folder (recommended `Documents/PocketCode`) and survives uninstall/reinstall; restore requires re-picking the folder and entering the passphrase after reinstall or OS Clear data.
- In-app Privacy → Device backup actions: Set up, Back up now, Restore, Delete backup, Clear all data; automatic backups while enabled with last-backup time; 25 MiB limit; provider keys/tokens are inside the encrypted snapshot.
- Platform boundary: OS Settings → Clear data wipes app-private data and revokes folder permission but leaves the external snapshot file; in-app Clear all data removes both when folder deletion succeeds, otherwise aborts and reports the backup may remain.
In `README.md`, update the Runtime App Screens System/Android sections with one short bullet each for: default Chat tab, context-aware suggestions, and device backup summary with a pointer to `ANDROID.md`.

- [ ] **Step 2: Run every verification command**

From repo root (run each command separately in PowerShell and check `$LASTEXITCODE`):
- `npm run typecheck` → exit 0.
- `npm test` → all tests PASS.
- `npm run lint` → record exact exit status and any pre-existing failures; report BLOCKED/FAIL rather than claiming success if failures remain.
- `npm run build` → if it fails only because `DATABASE_URL` is missing in this environment, report that as BLOCKED and do not claim success; do not invent a database URL.
From `android/`:
- `.\gradlew.bat :app:testDebugUnitTest` → BUILD SUCCESSFUL.
- `.\gradlew.bat :app:assembleDebug` → BUILD SUCCESSFUL (report exact output/status; if SDK/network blocks it, report BLOCKED).
- Manual device/emulator checklist to report as NOT RUN unless actually executed: create data → enable backup → `adb install -r` vs uninstall/reinstall restore flow → wrong passphrase error → Clear all data → device-only fallback after revoking folder permission.

- [ ] **Step 3: Final report**

Report changed files, exact commands run, pass/fail/blocked status, and remaining manual device checks. Do not stage or commit.
