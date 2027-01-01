package app.pocketharness.claude.backup

import android.content.Context
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock

/**
 * Shared runtime coordination for device backup:
 * - one exclusive write/maintenance gate shared by LocalStore mutations, snapshots,
 *   setup, restore, delete, and clear;
 * - maintenance mode that blocks new agent runs while restore/clear is in progress;
 * - access to the process-wide [BackupManager].
 */
object BackupRuntime {

    private const val MAINTENANCE_ERROR =
        "A data restore or clear is in progress. Try again in a moment."

    private val gate = Mutex()
    private val maintenanceLock = Any()
    private var maintenanceCount = 0

    @Volatile
    private var manager: BackupManager? = null

    @Volatile
    var maintenanceActive: Boolean = false
        private set

    fun init(context: Context): BackupManager {
        val existing = manager
        if (existing != null) return existing
        synchronized(this) {
            manager?.let { return it }
            val created = BackupManager(context.applicationContext)
            manager = created
            // Interrupted-restore recovery does file IO and a full data apply.
            // Run it on the IO dispatcher so startup (called from the main
            // thread) is not doing disk work itself; completion is still
            // awaited so the embedded server never serves pre-restore state.
            runBlocking(Dispatchers.IO) {
                created.recoverIfNeeded()
                created.catchUpIfDirty()
            }
            return created
        }
    }

    fun managerOrNull(): BackupManager? = manager

    /**
     * Runs a LocalStore mutation under the write gate. The dirty marker and debounce
     * scheduling happen on success, while the gate is still held so a snapshot cannot
     * slip in between the write and the dirty flag.
     */
    suspend fun <T> mutate(block: suspend () -> T): T {
        assertNotMaintaining()
        return gate.withLock {
            assertNotMaintaining()
            val result = block()
            managerOrNull()?.markDirtyAndSchedule()
            result
        }
    }

    suspend fun <T> withGate(block: suspend () -> T): T = gate.withLock { block() }

    /**
     * Marks maintenance active before waiting for the gate so new agent runs are
     * rejected immediately while in-flight writes drain. The mutex is non-reentrant:
     * callers must not call [mutate] or [withGate] inside the block.
     */
    suspend fun <T> beginMaintenance(block: suspend () -> T): T {
        synchronized(maintenanceLock) {
            maintenanceCount += 1
            maintenanceActive = true
        }
        try {
            return gate.withLock { block() }
        } finally {
            synchronized(maintenanceLock) {
                if (maintenanceCount > 0) maintenanceCount -= 1
                maintenanceActive = maintenanceCount > 0
            }
        }
    }

    fun assertNotMaintaining() {
        if (maintenanceActive || managerOrNull()?.isRestoreInProgress() == true) {
            throw IllegalArgumentException(MAINTENANCE_ERROR)
        }
    }

    fun requestSync(immediate: Boolean = false) {
        managerOrNull()?.requestSync(immediate)
    }

    fun flush() {
        managerOrNull()?.flush()
    }
}
