package app.pocketharness.claude.backup

import org.junit.Assert.assertEquals
import org.junit.Test

class BackupPluginRulesTest {

    @Test
    fun fullReadWriteGrantIsAccepted() {
        assertEquals(
            FolderGrantDecision.READ_WRITE,
            BackupPluginRules.decideFolderGrant(grantedRead = true, grantedWrite = true),
        )
    }

    @Test
    fun missingReportedFlagsFallBackToReadWriteAttempt() {
        assertEquals(
            FolderGrantDecision.READ_WRITE,
            BackupPluginRules.decideFolderGrant(grantedRead = false, grantedWrite = false),
        )
    }

    @Test
    fun readOnlyGrantIsRejected() {
        assertEquals(
            FolderGrantDecision.REJECT_PARTIAL,
            BackupPluginRules.decideFolderGrant(grantedRead = true, grantedWrite = false),
        )
    }

    @Test
    fun writeOnlyGrantIsRejected() {
        assertEquals(
            FolderGrantDecision.REJECT_PARTIAL,
            BackupPluginRules.decideFolderGrant(grantedRead = false, grantedWrite = true),
        )
    }
}
