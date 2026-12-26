package app.pocketharness.claude.backup

import android.content.Context
import android.net.Uri
import android.os.Build
import android.provider.DocumentsContract
import androidx.room.withTransaction
import app.pocketharness.claude.local.LocalDatabase
import app.pocketharness.claude.local.RecordDao
import app.pocketharness.claude.local.RecordEntity
import app.pocketharness.claude.local.SecretBox
import app.pocketharness.claude.local.nowIso
import app.pocketharness.claude.local.parseJsonObject
import java.io.ByteArrayOutputStream
import java.io.File
import java.io.FileOutputStream
import java.io.IOException
import java.io.InputStream
import java.security.SecureRandom
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.withContext
import kotlinx.serialization.json.JsonPrimitive

/**
 * Pure record/JSON helpers shared by snapshot creation, restore validation, and recovery.
 * Kept free of Android framework calls so they can be unit tested on the JVM.
 */
internal object BackupSnapshotRules {

    const val CORRUPT_SECRET_RECORD_MESSAGE =
        "The backup contains a corrupt provider or connector record."

    fun extractSecrets(
        records: List<BackupRecord>,
        decrypt: (String?) -> String,
    ): Pair<Map<String, String>, Map<String, String>> {
        val providerSecrets = LinkedHashMap<String, String>()
        val connectorSecrets = LinkedHashMap<String, String>()
        for (record in records) {
            when (record.kind) {
                "provider" -> extractSecret(record.json, "apiKeyEncrypted", decrypt)?.let {
                    providerSecrets[record.id] = it
                }
                "connector" -> extractSecret(record.json, "tokenEncrypted", decrypt)?.let {
                    connectorSecrets[record.id] = it
                }
            }
        }
        return providerSecrets to connectorSecrets
    }

    /**
     * [BackupPayload.applySecrets] leaves malformed provider/connector JSON untouched,
     * which could carry stale old-install ciphertext into restored data. Restore and
     * recovery reject such payloads before writing anything.
     */
    fun validateRestorableRecords(records: List<BackupRecord>) {
        for (record in records) {
            if (record.kind != "provider" && record.kind != "connector") continue
            try {
                parseJsonObject(record.json)
            } catch (e: Exception) {
                throw IllegalArgumentException(CORRUPT_SECRET_RECORD_MESSAGE)
            }
        }
    }

    fun folderNameFromDocumentId(documentId: String): String {
        val path = documentId.substringAfter(':', documentId).trim('/')
        val last = path.substringAfterLast('/', path)
        return last.ifBlank { "Backup folder" }
    }

    private fun extractSecret(
        json: String,
        field: String,
        decrypt: (String?) -> String,
    ): String? {
        val encrypted = stringField(json, field)?.takeIf { it.isNotBlank() } ?: return null
        val plain = decrypt(encrypted)
        return plain.takeIf { it.isNotBlank() }
    }

    private fun stringField(json: String, field: String): String? = try {
        val primitive = parseJsonObject(json)[field] as? JsonPrimitive
        if (primitive != null && primitive.isString) primitive.content else null
    } catch (e: Exception) {
        null
    }
}

internal fun readableErrorMessage(error: Throwable, fallback: String): String =
    error.message?.trim()?.takeIf { it.isNotEmpty() } ?: fallback

/**
 * A snapshot must only clear the persisted dirty marker when no newer sync request
 * (preference nudge, LocalStore mutation, flush) arrived while it was running.
 */
internal fun shouldClearDirtyAtCommit(snapshotGeneration: Long, currentGeneration: Long): Boolean =
    snapshotGeneration == currentGeneration

internal const val RESTORE_IN_PROGRESS_SETUP_ERROR =
    "A restore is in progress. Restart the app before setting up backup."
internal const val NO_BACKUP_CONFIGURED_ERROR =
    "No device backup is configured on this device."
internal const val BACKUP_FILE_TOO_LARGE_ERROR = "The backup file is too large."

/**
 * Setup must not snapshot a torn restore-in-progress state and clear the dirty
 * marker, which would cement a mixed snapshot. The user has to restart so startup
 * recovery can finish or abandon the interrupted restore first.
 */
internal fun requireNoRestoreInProgress(restoreInProgress: Boolean) {
    if (restoreInProgress) {
        throw IllegalArgumentException(RESTORE_IN_PROGRESS_SETUP_ERROR)
    }
}

internal fun requireBackupFolderForDelete(folderUri: String?): String =
    folderUri?.takeIf { it.isNotBlank() }
        ?: throw IllegalArgumentException(NO_BACKUP_CONFIGURED_ERROR)

internal enum class FullClearBackupAction {
    DELETE_CONFIGURED,
    FAIL_INCOMPLETE_CONFIG,
    UNKNOWN_REMAINS,
}

/**
 * Decides how a full clear handles the external backup. Without a folder configured
 * in this install (for example after a reinstall) the app cannot know whether an
 * earlier install's backup still exists, so it must report that the file may remain.
 */
internal fun fullClearBackupAction(folderUri: String?, enabled: Boolean): FullClearBackupAction =
    when {
        !folderUri.isNullOrBlank() -> FullClearBackupAction.DELETE_CONFIGURED
        enabled -> FullClearBackupAction.FAIL_INCOMPLETE_CONFIG
        else -> FullClearBackupAction.UNKNOWN_REMAINS
    }

/**
 * Reads at most [maxBytes] from [input], rejecting larger streams before they are
 * fully buffered in memory.
 */
internal fun readBoundedBytes(input: InputStream, maxBytes: Int): ByteArray {
    require(maxBytes >= 0) { "maxBytes must be non-negative." }
    val out = ByteArrayOutputStream(minOf(maxBytes, 64 * 1024))
    val chunk = ByteArray(64 * 1024)
    var total = 0
    while (true) {
        val read = input.read(chunk)
        if (read < 0) break
        if (read == 0) continue
        if (total > maxBytes - read) {
            throw IOException(BACKUP_FILE_TOO_LARGE_ERROR)
        }
        out.write(chunk, 0, read)
        total += read
    }
    return out.toByteArray()
}

class BackupManager(context: Context) {

    data class BackupStatus(
        val enabled: Boolean,
        val lastBackupAt: String?,
        val lastError: String?,
        val folderName: String?,
    )

    data class FolderInfo(
        val folderName: String,
        val hasExistingBackup: Boolean,
    )

    data class ClearResult(
        val cleared: Boolean,
        val backupRemains: Boolean,
    )

    companion object {
        const val PREFS_NAME = "pocketcode_backup"
        const val CAPACITOR_STORAGE_PREFS = "CapacitorStorage"

        const val ACTIVE_FILE = "pocketcode-backup.pcb"
        const val PREV_FILE = "pocketcode-backup.prev.pcb"
        const val TMP_FILE = "pocketcode-backup.tmp"
        const val STAGED_FILE = "restore-staged.bin"

        private const val MIME_TYPE = "application/octet-stream"
        private const val SALT_BYTES = 16
        private const val DEBOUNCE_MS = 2_000L

        private const val KEY_ENABLED = "enabled"
        private const val KEY_FOLDER_URI = "folderUri"
        private const val KEY_KDF = "kdf"
        private const val KEY_ITERATIONS = "iterations"
        private const val KEY_SALT = "salt"
        private const val KEY_WRAPPED_KEY = "wrappedKey"
        private const val KEY_LAST_BACKUP_AT = "lastBackupAt"
        private const val KEY_LAST_ERROR = "lastError"
        private const val KEY_DIRTY = "dirty"
        private const val KEY_RESTORE_IN_PROGRESS = "restoreInProgress"

        private const val ACTIVE_RUN_ERROR =
            "Finish or stop the active run before restoring or clearing data."
        private const val NO_BACKUP_ERROR = "No backup found in this folder."
        private const val CORRUPT_BACKUP_ERROR = "Wrong passphrase or corrupt backup."
        private const val FOLDER_ACCESS_ERROR = "Could not access the backup folder."
        private const val WRITE_FAILED_ERROR = "Could not write the backup."
        private const val DELETE_BACKUP_ERROR = "Could not delete the device backup."
        private const val CLEAR_BACKUP_ERROR =
            "Could not delete the device backup, so nothing was cleared."
        private const val KEY_UNAVAILABLE_ERROR =
            "Could not unlock the backup key. Set up backup again."
        private const val CONFIG_INCOMPLETE_ERROR =
            "Backup configuration is incomplete. Set up backup again."
        private const val NOT_SETUP_ERROR = "Backup is not set up."
        private const val INTERRUPTED_RESTORE_ERROR =
            "Could not complete the interrupted restore."
    }

    private val appContext: Context = context.applicationContext ?: context
    private val prefs = appContext.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
    private val database = LocalDatabase.get(appContext)
    private val dao: RecordDao = database.records()
    private val secureRandom = SecureRandom()

    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.IO)
    private val syncLock = Any()
    private var debounceJob: Job? = null
    private var syncGeneration: Long = 0L
    private var lastRejectedPayloadSize: Long? = null

    private data class BackupConfig(
        val folderUri: Uri,
        val kdf: String,
        val iterations: Int,
        val salt: ByteArray,
        val wrappedKey: String,
    )

    private data class SnapshotPayload(
        val createdAt: String,
        val bytes: ByteArray,
    )

    // ---------------------------------------------------------------------
    // Status / inspection
    // ---------------------------------------------------------------------

    fun isRestoreInProgress(): Boolean =
        prefs.getBoolean(KEY_RESTORE_IN_PROGRESS, false)

    fun status(): BackupStatus {
        val enabled = prefs.getBoolean(KEY_ENABLED, false)
        val lastBackupAt = prefs.getString(KEY_LAST_BACKUP_AT, null)?.takeIf { it.isNotBlank() }
        val lastError = prefs.getString(KEY_LAST_ERROR, null)?.takeIf { it.isNotBlank() }
        val folderString = prefs.getString(KEY_FOLDER_URI, null)?.takeIf { it.isNotBlank() }
        val folderName = folderString?.let { value ->
            runCatching { folderDisplayName(Uri.parse(value)) }.getOrNull()
                ?: runCatching {
                    BackupSnapshotRules.folderNameFromDocumentId(
                        DocumentsContract.getTreeDocumentId(Uri.parse(value)),
                    )
                }.getOrNull()
        }
        return BackupStatus(
            enabled = enabled,
            lastBackupAt = lastBackupAt,
            lastError = lastError,
            folderName = folderName,
        )
    }

    fun inspectFolder(folderUri: Uri): FolderInfo {
        try {
            val folderName = folderDisplayName(folderUri)
            val names = listChildren(folderUri).map { it.first }
            return FolderInfo(
                folderName = folderName,
                hasExistingBackup = ACTIVE_FILE in names || PREV_FILE in names,
            )
        } catch (e: Exception) {
            throw IllegalArgumentException(FOLDER_ACCESS_ERROR)
        }
    }

    // ---------------------------------------------------------------------
    // Setup / manual snapshot
    // ---------------------------------------------------------------------

    suspend fun setup(
        folderUri: Uri,
        passphrase: CharArray,
        replaceExisting: Boolean,
    ): BackupStatus = withContext(Dispatchers.IO) {
        BackupValidation.validatePassphrase(String(passphrase))
        BackupRuntime.withGate {
            requireNoRestoreInProgress(isRestoreInProgress())
            val info = inspectFolder(folderUri)
            BackupValidation.requireSetupAllowed(info.hasExistingBackup, replaceExisting)
            val salt = ByteArray(SALT_BYTES).also { secureRandom.nextBytes(it) }
            val kdf = BackupCrypto.kdfAlgorithmForSdk(Build.VERSION.SDK_INT)
            val iterations = BackupCrypto.DEFAULT_ITERATIONS
            val saltHex = BackupCrypto.toHex(salt)
            val key = BackupCrypto.deriveKeyBytes(passphrase, salt, iterations, kdf)
            try {
                val wrappedKey = SecretBox.encrypt(BackupCrypto.toHex(key))
                    ?: throw IllegalStateException(KEY_UNAVAILABLE_ERROR)
                val payload = buildSnapshotPayloadLocked()
                try {
                    val envelope = BackupCrypto.encryptWithKey(
                        payload.bytes,
                        key,
                        kdf,
                        iterations,
                        salt,
                    )
                    writeSnapshotLocked(folderUri, envelope, key)
                } finally {
                    payload.bytes.fill(0)
                }
                val committed = prefs.edit()
                    .putBoolean(KEY_ENABLED, true)
                    .putString(KEY_FOLDER_URI, folderUri.toString())
                    .putString(KEY_KDF, kdf)
                    .putInt(KEY_ITERATIONS, iterations)
                    .putString(KEY_SALT, saltHex)
                    .putString(KEY_WRAPPED_KEY, wrappedKey)
                    .putString(KEY_LAST_BACKUP_AT, payload.createdAt)
                    .putString(KEY_LAST_ERROR, null)
                    .putBoolean(KEY_DIRTY, false)
                    .commit()
                if (!committed) {
                    throw IllegalStateException("Could not save backup settings.")
                }
                cancelPendingSync()
            } finally {
                key.fill(0)
            }
            status()
        }
    }

    suspend fun snapshotNow(): BackupStatus = withContext(Dispatchers.IO) {
        cancelPendingSync()
        try {
            snapshotNowInternal()
        } catch (e: CancellationException) {
            throw e
        } catch (e: Exception) {
            val message = readableErrorMessage(e, WRITE_FAILED_ERROR)
            prefs.edit().putString(KEY_LAST_ERROR, message).commit()
            throw IllegalArgumentException(message)
        }
    }

    // ---------------------------------------------------------------------
    // Restore
    // ---------------------------------------------------------------------

    suspend fun restore(folderUri: Uri, passphrase: CharArray): BackupStatus =
        withContext(Dispatchers.IO) {
            BackupRuntime.beginMaintenance {
                cancelPendingSync()
                val current = currentBackupRecords()
                if (BackupPayload.hasActiveRuns(current)) {
                    throw IllegalArgumentException(ACTIVE_RUN_ERROR)
                }

                val candidates = try {
                    val byName = listChildren(folderUri).associate { it.first to it.second }
                    listOfNotNull(byName[ACTIVE_FILE], byName[PREV_FILE])
                } catch (e: Exception) {
                    throw IllegalArgumentException(FOLDER_ACCESS_ERROR)
                }
                if (candidates.isEmpty()) {
                    throw IllegalArgumentException(NO_BACKUP_ERROR)
                }

                var winningEnvelope: ByteArray? = null
                var winningPayload: ByteArray? = null
                var winningDecoded: DecodedBackup? = null
                var corruptSecretMessage: String? = null
                for (candidate in candidates) {
                    val bytes = try {
                        readDocument(candidate)
                    } catch (e: Exception) {
                        continue
                    }
                    val plain = try {
                        BackupCrypto.decrypt(bytes, passphrase)
                    } catch (e: Exception) {
                        continue
                    }
                    val decoded = try {
                        BackupPayload.decode(plain)
                    } catch (e: Exception) {
                        continue
                    }
                    try {
                        BackupSnapshotRules.validateRestorableRecords(decoded.records)
                    } catch (e: IllegalArgumentException) {
                        corruptSecretMessage = e.message
                        continue
                    }
                    winningEnvelope = bytes
                    winningPayload = plain
                    winningDecoded = decoded
                    break
                }
                if (winningEnvelope == null || winningPayload == null || winningDecoded == null) {
                    throw IllegalArgumentException(corruptSecretMessage ?: CORRUPT_BACKUP_ERROR)
                }
                val envelope = winningEnvelope
                val payloadBytes = winningPayload
                val decoded = winningDecoded

                val staged = stagedFile()
                try {
                    staged.parentFile?.let { parent ->
                        if (!parent.exists()) parent.mkdirs()
                    }
                    FileOutputStream(staged).use { out ->
                        out.write(payloadBytes)
                        out.flush()
                        out.fd.sync()
                    }
                } catch (e: Exception) {
                    staged.delete()
                    throw IllegalArgumentException("Could not prepare the restore.")
                } finally {
                    payloadBytes.fill(0)
                }
                // Derive/wrap and commit the restore config together with the
                // restoreInProgress marker in one atomic prefs write before touching
                // data. Startup recovery then only re-applies the staged payload and
                // can never apply data without the restored folder/key config.
                val configCommitted = try {
                    val header = BackupCrypto.parseHeader(envelope)
                    val key = BackupCrypto.deriveKeyBytes(
                        passphrase,
                        header.salt,
                        header.iterations,
                        header.kdf,
                    )
                    val wrappedKey = try {
                        SecretBox.encrypt(BackupCrypto.toHex(key))
                    } finally {
                        key.fill(0)
                    } ?: throw IllegalStateException(KEY_UNAVAILABLE_ERROR)
                    prefs.edit()
                        .putBoolean(KEY_RESTORE_IN_PROGRESS, true)
                        .putBoolean(KEY_ENABLED, true)
                        .putString(KEY_FOLDER_URI, folderUri.toString())
                        .putString(KEY_KDF, header.kdf)
                        .putInt(KEY_ITERATIONS, header.iterations)
                        .putString(KEY_SALT, BackupCrypto.toHex(header.salt))
                        .putString(KEY_WRAPPED_KEY, wrappedKey)
                        .putString(KEY_LAST_BACKUP_AT, decoded.createdAt)
                        .putString(KEY_LAST_ERROR, null)
                        .putBoolean(KEY_DIRTY, false)
                        .commit()
                } catch (e: Exception) {
                    staged.delete()
                    throw IllegalArgumentException(
                        readableErrorMessage(e, "Could not complete the restore."),
                    )
                }
                if (!configCommitted) {
                    staged.delete()
                    throw IllegalArgumentException("Could not save backup settings.")
                }

                try {
                    applyDecodedData(decoded)
                    val markerCleared = prefs.edit()
                        .putBoolean(KEY_RESTORE_IN_PROGRESS, false)
                        .putString(KEY_LAST_ERROR, null)
                        .commit()
                    if (!markerCleared) {
                        throw IllegalStateException("Could not finish the restore.")
                    }
                    staged.delete()
                } catch (e: CancellationException) {
                    throw e
                } catch (e: Exception) {
                    val message = readableErrorMessage(e, "Could not complete the restore.")
                    prefs.edit().putString(KEY_LAST_ERROR, message).commit()
                    throw IllegalArgumentException(message)
                }
                status()
            }
        }

    /**
     * Startup recovery for a process death during restore. Re-applies the staged
     * decrypted payload idempotently without needing the passphrase again.
     */
    fun recoverIfNeeded() {
        val staged = stagedFile()
        if (!prefs.getBoolean(KEY_RESTORE_IN_PROGRESS, false)) {
            if (staged.exists()) staged.delete()
            return
        }
        if (!staged.isFile) {
            val cleared = prefs.edit()
                .putBoolean(KEY_RESTORE_IN_PROGRESS, false)
                .putString(KEY_LAST_ERROR, INTERRUPTED_RESTORE_ERROR)
                .commit()
            if (!cleared) {
                prefs.edit().putString(KEY_LAST_ERROR, INTERRUPTED_RESTORE_ERROR).commit()
            }
            return
        }
        val decoded = try {
            val parsed = BackupPayload.decode(staged.readBytes())
            BackupSnapshotRules.validateRestorableRecords(parsed.records)
            parsed
        } catch (e: Exception) {
            val cleared = prefs.edit()
                .putBoolean(KEY_RESTORE_IN_PROGRESS, false)
                .putString(KEY_LAST_ERROR, INTERRUPTED_RESTORE_ERROR)
                .commit()
            if (cleared) {
                staged.delete()
            } else {
                prefs.edit().putString(KEY_LAST_ERROR, INTERRUPTED_RESTORE_ERROR).commit()
            }
            return
        }
        try {
            runBlocking(Dispatchers.IO) {
                BackupRuntime.beginMaintenance {
                    if (prefs.getBoolean(KEY_RESTORE_IN_PROGRESS, false)) {
                        applyDecodedData(decoded)
                    }
                }
            }
            val cleared = prefs.edit()
                .putBoolean(KEY_RESTORE_IN_PROGRESS, false)
                .putString(KEY_LAST_ERROR, null)
                .commit()
            if (cleared) {
                staged.delete()
            } else {
                prefs.edit().putString(KEY_LAST_ERROR, INTERRUPTED_RESTORE_ERROR).commit()
            }
        } catch (e: Exception) {
            prefs.edit()
                .putString(KEY_LAST_ERROR, readableErrorMessage(e, INTERRUPTED_RESTORE_ERROR))
                .commit()
        }
    }

    // ---------------------------------------------------------------------
    // Delete backup / clear all data
    // ---------------------------------------------------------------------

    suspend fun deleteBackup(): BackupStatus = withContext(Dispatchers.IO) {
        BackupRuntime.withGate {
            cancelPendingSync()
            val folderString = requireBackupFolderForDelete(
                prefs.getString(KEY_FOLDER_URI, null),
            )
            try {
                deleteSnapshotDocuments(Uri.parse(folderString))
            } catch (e: Exception) {
                throw IllegalArgumentException(DELETE_BACKUP_ERROR)
            }
            if (!prefs.edit().clear().commit()) {
                throw IllegalArgumentException(DELETE_BACKUP_ERROR)
            }
            stagedFile().delete()
            status()
        }
    }

    suspend fun clearAll(deviceOnly: Boolean): ClearResult = withContext(Dispatchers.IO) {
        BackupRuntime.beginMaintenance {
            cancelPendingSync()
            val current = currentBackupRecords()
            if (BackupPayload.hasActiveRuns(current)) {
                throw IllegalArgumentException(ACTIVE_RUN_ERROR)
            }
            val folderString = prefs.getString(KEY_FOLDER_URI, null)?.takeIf { it.isNotBlank() }
            val enabled = prefs.getBoolean(KEY_ENABLED, false)
            val backupRemains: Boolean
            if (!deviceOnly) {
                when (fullClearBackupAction(folderString, enabled)) {
                    FullClearBackupAction.DELETE_CONFIGURED -> {
                        try {
                            deleteSnapshotDocuments(Uri.parse(folderString!!))
                        } catch (e: Exception) {
                            throw IllegalArgumentException(CLEAR_BACKUP_ERROR)
                        }
                        backupRemains = false
                    }
                    FullClearBackupAction.FAIL_INCOMPLETE_CONFIG -> {
                        throw IllegalArgumentException(CLEAR_BACKUP_ERROR)
                    }
                    FullClearBackupAction.UNKNOWN_REMAINS -> {
                        backupRemains = true
                    }
                }
            } else {
                backupRemains = if (folderString == null) {
                    false
                } else {
                    try {
                        inspectFolder(Uri.parse(folderString)).hasExistingBackup
                    } catch (e: Exception) {
                        true
                    }
                }
            }

            val capacitorPrefs = appContext.getSharedPreferences(
                CAPACITOR_STORAGE_PREFS,
                Context.MODE_PRIVATE,
            )
            if (!capacitorPrefs.edit().clear().commit()) {
                throw IllegalStateException("Could not clear device preferences.")
            }
            database.withTransaction { dao.clearAll() }
            stagedFile().delete()
            if (!prefs.edit().clear().commit()) {
                throw IllegalStateException("Could not clear backup settings.")
            }
            ClearResult(
                cleared = true,
                backupRemains = backupRemains,
            )
        }
    }

    // ---------------------------------------------------------------------
    // Automatic sync scheduling
    // ---------------------------------------------------------------------

    internal fun markDirtyAndSchedule() {
        if (!prefs.getBoolean(KEY_ENABLED, false)) return
        val wasDirty = prefs.getBoolean(KEY_DIRTY, false)
        val hasPending = synchronized(syncLock) { debounceJob?.isActive == true }
        // Leading immediate snapshot for the first change of an idle cycle,
        // trailing ~2s debounce for changes that arrive while a sync is pending/running.
        requestSync(immediate = !wasDirty && !hasPending)
    }

    fun requestSync(immediate: Boolean) {
        if (!prefs.getBoolean(KEY_ENABLED, false)) return
        if (prefs.getBoolean(KEY_RESTORE_IN_PROGRESS, false)) return
        synchronized(syncLock) {
            syncGeneration += 1
            if (!prefs.edit().putBoolean(KEY_DIRTY, true).commit()) return
            val previous = debounceJob
            debounceJob = null
            previous?.cancel()
            debounceJob = scope.launch {
                if (!immediate) {
                    try {
                        delay(DEBOUNCE_MS)
                    } catch (e: CancellationException) {
                        return@launch
                    }
                }
                val self = coroutineContext[Job]
                synchronized(syncLock) {
                    if (debounceJob === self) debounceJob = null
                }
                if (!prefs.getBoolean(KEY_ENABLED, false)) return@launch
                try {
                    snapshotNowInternal()
                } catch (e: CancellationException) {
                    throw e
                } catch (e: Exception) {
                    if (!prefs.getBoolean(KEY_RESTORE_IN_PROGRESS, false)) {
                        prefs.edit()
                            .putString(
                                KEY_LAST_ERROR,
                                readableErrorMessage(e, WRITE_FAILED_ERROR),
                            )
                            .commit()
                    }
                }
            }
        }
    }

    fun flush() {
        if (!prefs.getBoolean(KEY_ENABLED, false)) return
        val hasPending = prefs.getBoolean(KEY_DIRTY, false) ||
            synchronized(syncLock) { debounceJob?.isActive == true }
        if (!hasPending) return
        requestSync(immediate = true)
    }

    internal fun catchUpIfDirty() {
        if (prefs.getBoolean(KEY_ENABLED, false) && prefs.getBoolean(KEY_DIRTY, false)) {
            requestSync(immediate = true)
        }
    }

    private fun cancelPendingSync() {
        synchronized(syncLock) {
            val previous = debounceJob
            debounceJob = null
            previous?.cancel()
        }
    }

    private suspend fun snapshotNowInternal(): BackupStatus = BackupRuntime.withGate {
        if (prefs.getBoolean(KEY_RESTORE_IN_PROGRESS, false)) {
            throw IllegalStateException(
                "A data restore is in progress. Try again in a moment.",
            )
        }
        val startGeneration = synchronized(syncLock) { syncGeneration }
        val config = requireEnabledConfig()
        val payload = buildSnapshotPayloadLocked()
        val key = unwrapKey(config.wrappedKey)
        try {
            val envelope = BackupCrypto.encryptWithKey(
                payload.bytes,
                key,
                config.kdf,
                config.iterations,
                config.salt,
            )
            writeSnapshotLocked(config.folderUri, envelope, key)
        } finally {
            key.fill(0)
            payload.bytes.fill(0)
        }
        val committed = synchronized(syncLock) {
            val clearDirty = shouldClearDirtyAtCommit(startGeneration, syncGeneration)
            prefs.edit()
                .putString(KEY_LAST_BACKUP_AT, payload.createdAt)
                .putBoolean(KEY_DIRTY, !clearDirty)
                .putString(KEY_LAST_ERROR, null)
                .commit()
        }
        if (!committed) {
            throw IllegalStateException("Could not save backup status.")
        }
        status()
    }

    // ---------------------------------------------------------------------
    // Payload / config helpers
    // ---------------------------------------------------------------------

    private suspend fun currentBackupRecords(): List<BackupRecord> =
        database.withTransaction { dao.all() }.map {
            BackupRecord(it.kind, it.id, it.json, it.updatedAt)
        }

    private suspend fun buildSnapshotPayloadLocked(): SnapshotPayload {
        val entities = database.withTransaction { dao.all() }
        val records = entities.map {
            BackupRecord(it.kind, it.id, it.json, it.updatedAt)
        }
        val (providerSecrets, connectorSecrets) = BackupSnapshotRules.extractSecrets(records) {
            SecretBox.decrypt(it)
        }
        val clientPreferences = readCapacitorStorage()
        val minimumSize = BackupPayload.minimumEncodedSize(
            records,
            providerSecrets,
            connectorSecrets,
            clientPreferences,
        )
        if (minimumSize > BackupCrypto.MAX_PAYLOAD_BYTES || minimumSize == lastRejectedPayloadSize) {
            lastRejectedPayloadSize = minimumSize
            throw BackupPayloadException(BackupPayload.TOO_LARGE_MESSAGE)
        }
        lastRejectedPayloadSize = null
        val createdAt = nowIso()
        val bytes = BackupPayload.encode(
            records = records,
            providerSecrets = providerSecrets,
            connectorSecrets = connectorSecrets,
            clientPreferences = clientPreferences,
            createdAt = createdAt,
            appVersion = appVersion(),
        )
        return SnapshotPayload(createdAt, bytes)
    }

    private suspend fun applyDecodedData(decoded: DecodedBackup) {
        // Compute everything (including Keystore re-encryption) before committing any
        // state so a failure cannot leave preferences and Room torn.
        val normalized = BackupPayload.normalizeRestored(decoded.records, nowIso())
        val withSecrets = BackupPayload.applySecrets(
            normalized,
            decoded.providerSecrets,
            decoded.connectorSecrets,
            SecretBox::encrypt,
        )
        val entities = withSecrets.map {
            RecordEntity(it.kind, it.id, it.json, it.updatedAt)
        }
        database.withTransaction {
            dao.clearAll()
            dao.insertAll(entities)
        }
        val capacitorPrefs = appContext.getSharedPreferences(
            CAPACITOR_STORAGE_PREFS,
            Context.MODE_PRIVATE,
        )
        val editor = capacitorPrefs.edit().clear()
        decoded.clientPreferences.forEach { (key, value) -> editor.putString(key, value) }
        if (!editor.commit()) {
            throw IllegalStateException("Could not restore device preferences.")
        }
    }

    private fun readCapacitorStorage(): Map<String, String> {
        val all = appContext.getSharedPreferences(
            CAPACITOR_STORAGE_PREFS,
            Context.MODE_PRIVATE,
        ).all
        val result = LinkedHashMap<String, String>(all.size)
        for ((key, value) in all) {
            if (value is String) result[key] = value
        }
        return result
    }

    private fun appVersion(): String = try {
        @Suppress("DEPRECATION")
        val info = appContext.packageManager.getPackageInfo(appContext.packageName, 0)
        info.versionName?.takeIf { it.isNotBlank() } ?: "1.0"
    } catch (e: Exception) {
        "1.0"
    }

    private fun requireEnabledConfig(): BackupConfig {
        if (!prefs.getBoolean(KEY_ENABLED, false)) {
            throw IllegalArgumentException(NOT_SETUP_ERROR)
        }
        fun invalid(): Nothing = throw IllegalArgumentException(CONFIG_INCOMPLETE_ERROR)
        val folderString = prefs.getString(KEY_FOLDER_URI, null)?.takeIf { it.isNotBlank() }
            ?: invalid()
        val kdf = prefs.getString(KEY_KDF, null)?.takeIf { it.isNotBlank() } ?: invalid()
        val iterations = prefs.getInt(KEY_ITERATIONS, 0)
        if (iterations <= 0) invalid()
        val saltHex = prefs.getString(KEY_SALT, null)?.takeIf { it.isNotBlank() } ?: invalid()
        val wrappedKey = prefs.getString(KEY_WRAPPED_KEY, null)?.takeIf { it.isNotBlank() }
            ?: invalid()
        val salt = try {
            BackupCrypto.fromHex(saltHex)
        } catch (e: Exception) {
            invalid()
        }
        return BackupConfig(
            folderUri = Uri.parse(folderString),
            kdf = kdf,
            iterations = iterations,
            salt = salt,
            wrappedKey = wrappedKey,
        )
    }

    private fun unwrapKey(wrappedKey: String): ByteArray {
        val hex = SecretBox.decrypt(wrappedKey)
        if (hex.isBlank()) throw IllegalArgumentException(KEY_UNAVAILABLE_ERROR)
        return try {
            BackupCrypto.fromHex(hex)
        } catch (e: Exception) {
            throw IllegalArgumentException(KEY_UNAVAILABLE_ERROR)
        }
    }

    private fun stagedFile(): File = File(appContext.filesDir, STAGED_FILE)

    // ---------------------------------------------------------------------
    // SAF document helpers
    // ---------------------------------------------------------------------

    private fun treeDocumentUri(folderUri: Uri): Uri =
        DocumentsContract.buildDocumentUriUsingTree(
            folderUri,
            DocumentsContract.getTreeDocumentId(folderUri),
        )

    private fun folderDisplayName(folderUri: Uri): String {
        val treeDocId = DocumentsContract.getTreeDocumentId(folderUri)
        val documentUri = DocumentsContract.buildDocumentUriUsingTree(folderUri, treeDocId)
        return queryDisplayName(documentUri)
            ?: BackupSnapshotRules.folderNameFromDocumentId(treeDocId)
    }

    private fun queryDisplayName(uri: Uri): String? {
        val cursor = appContext.contentResolver.query(
            uri,
            arrayOf(DocumentsContract.Document.COLUMN_DISPLAY_NAME),
            null,
            null,
            null,
        ) ?: return null
        return cursor.use {
            if (!it.moveToFirst()) return@use null
            val index = it.getColumnIndex(DocumentsContract.Document.COLUMN_DISPLAY_NAME)
            if (index >= 0) it.getString(index) else null
        }
    }

    private fun listChildren(folderUri: Uri): List<Pair<String, Uri>> {
        val treeDocId = DocumentsContract.getTreeDocumentId(folderUri)
        val childrenUri =
            DocumentsContract.buildChildDocumentsUriUsingTree(folderUri, treeDocId)
        val cursor = appContext.contentResolver.query(
            childrenUri,
            arrayOf(
                DocumentsContract.Document.COLUMN_DOCUMENT_ID,
                DocumentsContract.Document.COLUMN_DISPLAY_NAME,
            ),
            null,
            null,
            null,
        ) ?: throw IOException(FOLDER_ACCESS_ERROR)
        return cursor.use { c ->
            val idIndex = c.getColumnIndex(DocumentsContract.Document.COLUMN_DOCUMENT_ID)
            val nameIndex = c.getColumnIndex(DocumentsContract.Document.COLUMN_DISPLAY_NAME)
            val result = ArrayList<Pair<String, Uri>>()
            while (c.moveToNext()) {
                val id = if (idIndex >= 0) c.getString(idIndex) else null
                val name = if (nameIndex >= 0) c.getString(nameIndex) else null
                if (id != null && name != null) {
                    result.add(name to DocumentsContract.buildDocumentUriUsingTree(folderUri, id))
                }
            }
            result
        }
    }

    private fun findChild(folderUri: Uri, name: String): Uri? =
        listChildren(folderUri).firstOrNull { it.first == name }?.second

    private fun readDocument(uri: Uri): ByteArray =
        appContext.contentResolver.openInputStream(uri)?.use {
            readBoundedBytes(it, BackupCrypto.MAX_ENVELOPE_BYTES)
        } ?: throw IOException("Could not read the backup file.")

    private fun writeBytes(uri: Uri, bytes: ByteArray) {
        val output = appContext.contentResolver.openOutputStream(uri, "wt")
            ?: throw IOException(WRITE_FAILED_ERROR)
        output.use {
            it.write(bytes)
            it.flush()
        }
    }

    /**
     * Writes the envelope to the tmp document, verifies the bytes can be decrypted with
     * the derived key, then rotates prev/active. If promotion fails, tmp is removed and
     * active/prev are left as intact as possible.
     */
    private fun writeSnapshotLocked(folderUri: Uri, envelope: ByteArray, key: ByteArray) {
        val resolver = appContext.contentResolver
        val parentUri = treeDocumentUri(folderUri)
        val tmpUri = try {
            findChild(folderUri, TMP_FILE)?.let { deleteDocumentStrict(it) }
            val created = DocumentsContract.createDocument(resolver, parentUri, MIME_TYPE, TMP_FILE)
                ?: throw IOException(WRITE_FAILED_ERROR)
            try {
                writeBytes(created, envelope)
                val readBack = resolver.openInputStream(created)?.use { it.readBytes() }
                    ?: throw IOException(WRITE_FAILED_ERROR)
                try {
                    val verified = BackupCrypto.decryptWithKey(readBack, key)
                    verified.fill(0)
                } catch (e: Exception) {
                    throw IOException(WRITE_FAILED_ERROR)
                }
                created
            } catch (e: Exception) {
                runCatching { deleteDocumentStrict(created) }
                throw e
            }
        } catch (e: Exception) {
            cleanupTmp(folderUri)
            throw if (e is IOException) e else IOException(WRITE_FAILED_ERROR, e)
        }

        try {
            findChild(folderUri, PREV_FILE)?.let { deleteDocumentStrict(it) }
            val activeUri = findChild(folderUri, ACTIVE_FILE)
            if (activeUri != null) {
                if (renameChild(folderUri, activeUri, PREV_FILE, ACTIVE_FILE)) {
                    if (!renameChild(folderUri, tmpUri, ACTIVE_FILE, TMP_FILE)) {
                        val target = findChild(folderUri, ACTIVE_FILE)
                            ?: DocumentsContract.createDocument(
                                resolver,
                                parentUri,
                                MIME_TYPE,
                                ACTIVE_FILE,
                            )
                            ?: throw IOException(WRITE_FAILED_ERROR)
                        copyDocument(tmpUri, target)
                        verifyDocument(target, key)
                        runCatching { deleteDocumentStrict(tmpUri) }
                    }
                } else {
                    // Providers without rename support: copy active -> prev, tmp -> active.
                    val prevTarget = findChild(folderUri, PREV_FILE)
                        ?: DocumentsContract.createDocument(
                            resolver,
                            parentUri,
                            MIME_TYPE,
                            PREV_FILE,
                        )
                        ?: throw IOException(WRITE_FAILED_ERROR)
                    copyDocument(activeUri, prevTarget)
                    copyDocument(tmpUri, activeUri)
                    verifyDocument(activeUri, key)
                    runCatching { deleteDocumentStrict(tmpUri) }
                }
            } else {
                if (!renameChild(folderUri, tmpUri, ACTIVE_FILE, TMP_FILE)) {
                    val target = findChild(folderUri, ACTIVE_FILE)
                        ?: DocumentsContract.createDocument(
                            resolver,
                            parentUri,
                            MIME_TYPE,
                            ACTIVE_FILE,
                        )
                        ?: throw IOException(WRITE_FAILED_ERROR)
                    copyDocument(tmpUri, target)
                    verifyDocument(target, key)
                    runCatching { deleteDocumentStrict(tmpUri) }
                }
            }
        } catch (e: Exception) {
            rollbackPromotion(folderUri, key)
            cleanupTmp(folderUri)
            throw if (e is IOException) e else IOException(WRITE_FAILED_ERROR, e)
        }
    }

    private fun verifyDocument(uri: Uri, key: ByteArray) {
        val bytes = readDocument(uri)
        try {
            val verified = BackupCrypto.decryptWithKey(bytes, key)
            verified.fill(0)
        } catch (e: Exception) {
            throw IOException(WRITE_FAILED_ERROR)
        }
    }

    private fun documentVerifies(uri: Uri?, key: ByteArray): Boolean {
        if (uri == null) return false
        return try {
            val bytes = readDocument(uri)
            val verified = BackupCrypto.decryptWithKey(bytes, key)
            verified.fill(0)
            true
        } catch (e: Exception) {
            false
        }
    }

    private fun renameChild(
        folderUri: Uri,
        uri: Uri,
        targetName: String,
        originalName: String,
    ): Boolean {
        val renamed = try {
            DocumentsContract.renameDocument(appContext.contentResolver, uri, targetName)
        } catch (e: Exception) {
            null
        }
        if (renamed != null) return true
        // Some providers return null even after renaming; verify by listing children.
        val children = runCatching { listChildren(folderUri) }.getOrNull() ?: return false
        val hasTarget = children.any { it.first == targetName }
        val hasOriginal = children.any { it.first == originalName }
        return hasTarget && !hasOriginal
    }

    private fun copyDocument(sourceUri: Uri, targetUri: Uri) {
        val resolver = appContext.contentResolver
        val input = resolver.openInputStream(sourceUri) ?: throw IOException(WRITE_FAILED_ERROR)
        input.use { source ->
            val output = resolver.openOutputStream(targetUri, "wt")
                ?: throw IOException(WRITE_FAILED_ERROR)
            output.use { target ->
                val buffer = ByteArray(64 * 1024)
                while (true) {
                    val read = source.read(buffer)
                    if (read < 0) break
                    target.write(buffer, 0, read)
                }
                target.flush()
            }
        }
    }

    private fun deleteDocumentStrict(uri: Uri) {
        val deleted = try {
            DocumentsContract.deleteDocument(appContext.contentResolver, uri)
        } catch (e: Exception) {
            throw IOException("Could not delete the backup file.", e)
        }
        if (!deleted) throw IOException("Could not delete the backup file.")
    }

    private fun deleteSnapshotDocuments(folderUri: Uri) {
        val names = setOf(ACTIVE_FILE, PREV_FILE, TMP_FILE)
        for ((name, uri) in listChildren(folderUri)) {
            if (name in names) deleteDocumentStrict(uri)
        }
        val remaining = listChildren(folderUri).any { it.first in names }
        if (remaining) throw IOException("Could not delete the backup file.")
    }

    private fun cleanupTmp(folderUri: Uri) {
        runCatching {
            findChild(folderUri, TMP_FILE)?.let { deleteDocumentStrict(it) }
        }
    }

    private fun rollbackPromotion(folderUri: Uri, key: ByteArray) {
        try {
            val active = findChild(folderUri, ACTIVE_FILE)
            if (active != null && documentVerifies(active, key)) return
            val prev = findChild(folderUri, PREV_FILE)
            if (prev != null) {
                val target = active ?: DocumentsContract.createDocument(
                    appContext.contentResolver,
                    treeDocumentUri(folderUri),
                    MIME_TYPE,
                    ACTIVE_FILE,
                ) ?: return
                copyDocument(prev, target)
                return
            }
            if (active != null) {
                runCatching { deleteDocumentStrict(active) }
            }
        } catch (_: Exception) {
            // Best effort; the previous snapshot remains available when possible.
        }
    }
}
