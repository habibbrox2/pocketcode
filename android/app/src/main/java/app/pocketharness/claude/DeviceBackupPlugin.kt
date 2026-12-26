package app.pocketharness.claude

import android.app.Activity
import android.content.Intent
import android.net.Uri
import android.os.Handler
import android.os.Looper
import androidx.activity.result.ActivityResult
import app.pocketharness.claude.backup.BackupManager
import app.pocketharness.claude.backup.BackupPluginRules
import app.pocketharness.claude.backup.BackupRuntime
import app.pocketharness.claude.backup.BackupValidation
import app.pocketharness.claude.backup.FolderGrantDecision
import app.pocketharness.claude.backup.readableErrorMessage
import com.getcapacitor.JSObject
import com.getcapacitor.Plugin
import com.getcapacitor.PluginCall
import com.getcapacitor.PluginMethod
import com.getcapacitor.annotation.ActivityCallback
import com.getcapacitor.annotation.CapacitorPlugin
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.launch
import org.json.JSONObject
import java.util.Collections
import java.util.LinkedHashSet
import java.util.concurrent.atomic.AtomicReference

@CapacitorPlugin(name = "DeviceBackup")
class DeviceBackupPlugin : Plugin() {

    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.IO)
    private val mainHandler = Handler(Looper.getMainLooper())

    /**
     * Folder selected through SAF in this plugin instance. It is never accepted from JS;
     * only [folderSelectionCallback] may assign it.
     */
    @Volatile
    private var chosenFolderUri: Uri? = null

    /**
     * Slot for the in-flight folder selection. It is claimed atomically before the
     * picker opens and held through permission persistence, folder inspection, and
     * resolve/reject so a second selection cannot overlap and overwrite the result.
     */
    private val pendingChooseCall = AtomicReference<PluginCall?>(null)

    /** Previously chosen folders whose persisted SAF grant can be released once a new folder is active. */
    private val staleFolderUris: MutableSet<Uri> =
        Collections.synchronizedSet(LinkedHashSet())

    @PluginMethod
    fun getStatus(call: PluginCall) {
        launchManagerCall(call, "Could not load backup status.") { manager ->
            statusPayload(manager.status())
        }
    }

    @PluginMethod
    fun chooseFolder(call: PluginCall) {
        if (!pendingChooseCall.compareAndSet(null, call)) {
            rejectOnMain(call, "Folder selection is already in progress.")
            return
        }
        val intent = Intent(Intent.ACTION_OPEN_DOCUMENT_TREE).apply {
            addFlags(
                Intent.FLAG_GRANT_READ_URI_PERMISSION or
                    Intent.FLAG_GRANT_WRITE_URI_PERMISSION or
                    Intent.FLAG_GRANT_PERSISTABLE_URI_PERMISSION or
                    Intent.FLAG_GRANT_PREFIX_URI_PERMISSION,
            )
        }
        mainHandler.post {
            val activity = getActivity()
            if (activity == null || activity.isFinishing || activity.isDestroyed) {
                pendingChooseCall.compareAndSet(call, null)
                rejectOnMain(call, "Folder selection is unavailable right now.")
                return@post
            }
            try {
                startActivityForResult(call, intent, "folderSelectionCallback")
            } catch (e: Exception) {
                pendingChooseCall.compareAndSet(call, null)
                rejectOnMain(call, "Could not open the folder picker.")
            }
        }
    }

    @ActivityCallback
    fun folderSelectionCallback(call: PluginCall?, result: ActivityResult) {
        val targetCall = call ?: pendingChooseCall.get() ?: return
        if (pendingChooseCall.get() !== targetCall) {
            rejectOnMain(targetCall, "Folder selection was cancelled.")
            return
        }
        val fail = { message: String ->
            pendingChooseCall.compareAndSet(targetCall, null)
            rejectOnMain(targetCall, message)
        }
        if (result.resultCode != Activity.RESULT_OK) {
            fail("Folder selection was cancelled.")
            return
        }
        val data = result.data
        val uri = data?.data
        if (data == null || uri == null) {
            fail("Could not access the backup folder.")
            return
        }
        val readWrite = Intent.FLAG_GRANT_READ_URI_PERMISSION or
            Intent.FLAG_GRANT_WRITE_URI_PERMISSION
        val granted = data.flags and readWrite
        val decision = BackupPluginRules.decideFolderGrant(
            grantedRead = (granted and Intent.FLAG_GRANT_READ_URI_PERMISSION) != 0,
            grantedWrite = (granted and Intent.FLAG_GRANT_WRITE_URI_PERMISSION) != 0,
        )
        if (decision != FolderGrantDecision.READ_WRITE) {
            fail(BackupPluginRules.READ_WRITE_GRANT_ERROR)
            return
        }
        val takeFlags = readWrite
        scope.launch {
            try {
                val resolver = getContext().contentResolver
                try {
                    resolver.takePersistableUriPermission(uri, takeFlags)
                } catch (e: Exception) {
                    throw IllegalArgumentException(BackupPluginRules.READ_WRITE_GRANT_ERROR, e)
                }
                val info = ensureManager().inspectFolder(uri)
                val previous = chosenFolderUri
                chosenFolderUri = uri
                if (previous != null && previous != uri) {
                    staleFolderUris.add(previous)
                }
                val payload = JSObject().apply {
                    put("folderName", info.folderName)
                    put("hasExistingBackup", info.hasExistingBackup)
                }
                pendingChooseCall.compareAndSet(targetCall, null)
                resolveOnMain(targetCall, payload)
            } catch (e: CancellationException) {
                throw e
            } catch (e: Exception) {
                pendingChooseCall.compareAndSet(targetCall, null)
                rejectOnMain(
                    targetCall,
                    readableErrorMessage(e, "Could not access the backup folder."),
                )
            }
        }
    }

    @PluginMethod
    fun setup(call: PluginCall) {
        val folderUri = chosenFolderUri
        if (folderUri == null) {
            rejectOnMain(call, "Choose a backup folder first.")
            return
        }
        val passphrase = try {
            BackupValidation.validatePassphrase(call.getString("passphrase"))
        } catch (e: Exception) {
            rejectOnMain(call, readableErrorMessage(e, "Enter a backup passphrase."))
            return
        }
        val replaceExisting = call.getBoolean("replaceExisting", false) == true
        launchManagerCall(call, "Could not set up device backup.") { manager ->
            val chars = passphrase.toCharArray()
            try {
                val staleBefore = snapshotStaleFolderUris()
                val status = manager.setup(folderUri, chars, replaceExisting)
                releaseStaleFolderGrants(staleBefore)
                statusPayload(status)
            } finally {
                chars.fill('\u0000')
            }
        }
    }

    @PluginMethod
    fun restore(call: PluginCall) {
        val folderUri = chosenFolderUri
        if (folderUri == null) {
            rejectOnMain(call, "Choose a backup folder first.")
            return
        }
        val passphrase = try {
            BackupValidation.validatePassphrase(call.getString("passphrase"))
        } catch (e: Exception) {
            rejectOnMain(call, readableErrorMessage(e, "Enter the backup passphrase."))
            return
        }
        launchManagerCall(call, "Could not restore the backup.") { manager ->
            val chars = passphrase.toCharArray()
            try {
                val staleBefore = snapshotStaleFolderUris()
                val status = manager.restore(folderUri, chars)
                releaseStaleFolderGrants(staleBefore)
                statusPayload(status)
            } finally {
                chars.fill('\u0000')
            }
        }
    }

    @PluginMethod
    fun deleteBackup(call: PluginCall) {
        launchManagerCall(call, "Could not delete the device backup.") { manager ->
            statusPayload(manager.deleteBackup())
        }
    }

    @PluginMethod
    fun syncNow(call: PluginCall) {
        launchManagerCall(call, "Could not back up now.") { manager ->
            statusPayload(manager.snapshotNow())
        }
    }

    @PluginMethod
    fun requestSync(call: PluginCall) {
        launchManagerCall(call, "Could not request a backup.") { manager ->
            manager.requestSync(false)
            JSObject().apply { put("ok", true) }
        }
    }

    @PluginMethod
    fun clearAll(call: PluginCall) {
        val deviceOnly = call.getBoolean("deviceOnly", false) == true
        launchManagerCall(call, "Could not clear app data.") { manager ->
            val result = manager.clearAll(deviceOnly)
            releaseAllFolderGrants()
            JSObject().apply {
                put("cleared", result.cleared)
                put("backupRemains", result.backupRemains)
            }
        }
    }

    override fun handleOnDestroy() {
        scope.cancel()
        val pending = pendingChooseCall.getAndSet(null)
        if (pending != null) {
            mainHandler.post { pending.reject("Backup operation was cancelled.") }
        }
    }

    private fun ensureManager(): BackupManager =
        BackupRuntime.managerOrNull() ?: BackupRuntime.init(getContext().applicationContext ?: getContext())

    private fun snapshotStaleFolderUris(): List<Uri> =
        synchronized(staleFolderUris) { staleFolderUris.toList() }

    /**
     * Called after setup/restore switches the active folder. Only previously retired
     * folders are released, never the folder currently held by the plugin or a folder
     * retired by a concurrent selection while this operation was running.
     */
    private fun releaseStaleFolderGrants(candidates: List<Uri>) {
        if (candidates.isEmpty()) return
        val current = chosenFolderUri
        val resolver = getContext().contentResolver
        val readWrite = Intent.FLAG_GRANT_READ_URI_PERMISSION or
            Intent.FLAG_GRANT_WRITE_URI_PERMISSION
        for (uri in candidates) {
            if (uri == current) continue
            val removed = synchronized(staleFolderUris) { staleFolderUris.remove(uri) }
            if (!removed) continue
            runCatching { resolver.releasePersistableUriPermission(uri, readWrite) }
        }
    }

    private fun releaseAllFolderGrants() {
        val stale = synchronized(staleFolderUris) {
            val copy = staleFolderUris.toList()
            staleFolderUris.clear()
            copy
        }
        val current = chosenFolderUri
        chosenFolderUri = null
        val uris = (stale + listOfNotNull(current)).distinct()
        if (uris.isEmpty()) return
        val resolver = getContext().contentResolver
        val readWrite = Intent.FLAG_GRANT_READ_URI_PERMISSION or
            Intent.FLAG_GRANT_WRITE_URI_PERMISSION
        for (uri in uris) {
            runCatching { resolver.releasePersistableUriPermission(uri, readWrite) }
        }
    }

    private fun statusPayload(status: BackupManager.BackupStatus): JSObject = JSObject().apply {
        put("supported", true)
        put("enabled", status.enabled)
        put("lastBackupAt", status.lastBackupAt ?: JSONObject.NULL)
        put("lastError", status.lastError ?: JSONObject.NULL)
        put("folderName", status.folderName ?: JSONObject.NULL)
    }

    private fun launchManagerCall(
        call: PluginCall,
        fallbackMessage: String,
        block: suspend (BackupManager) -> JSObject,
    ) {
        scope.launch {
            try {
                val payload = block(ensureManager())
                resolveOnMain(call, payload)
            } catch (e: CancellationException) {
                throw e
            } catch (e: Exception) {
                rejectOnMain(call, readableErrorMessage(e, fallbackMessage))
            }
        }
    }

    private fun resolveOnMain(call: PluginCall, payload: JSObject) {
        mainHandler.post { call.resolve(payload) }
    }

    private fun rejectOnMain(call: PluginCall, message: String) {
        mainHandler.post { call.reject(message) }
    }
}
