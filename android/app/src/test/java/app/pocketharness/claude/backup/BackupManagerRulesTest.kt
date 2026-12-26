package app.pocketharness.claude.backup

import java.io.ByteArrayInputStream
import java.io.IOException
import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertThrows
import org.junit.Test

class BackupManagerRulesTest {

    @Test
    fun extractSecretsDecryptsProviderKeysAndConnectorTokens() {
        val records = listOf(
            BackupRecord(
                kind = "provider",
                id = "provider-1",
                json = """{"id":"provider-1","apiKeyEncrypted":"wrapped-key"}""",
                updatedAt = 1L,
            ),
            BackupRecord(
                kind = "provider",
                id = "provider-blank",
                json = """{"id":"provider-blank","apiKeyEncrypted":"   "}""",
                updatedAt = 2L,
            ),
            BackupRecord(
                kind = "provider",
                id = "provider-undecryptable",
                json = """{"id":"provider-undecryptable","apiKeyEncrypted":"old-install-ciphertext"}""",
                updatedAt = 3L,
            ),
            BackupRecord(
                kind = "provider",
                id = "provider-malformed",
                json = "not json",
                updatedAt = 4L,
            ),
            BackupRecord(
                kind = "connector",
                id = "connector-1",
                json = """{"id":"connector-1","tokenEncrypted":"wrapped-token"}""",
                updatedAt = 5L,
            ),
            BackupRecord(
                kind = "connector",
                id = "connector-number",
                json = """{"id":"connector-number","tokenEncrypted":42}""",
                updatedAt = 6L,
            ),
            BackupRecord(
                kind = "project",
                id = "project-1",
                json = """{"id":"project-1","apiKeyEncrypted":"ignored"}""",
                updatedAt = 7L,
            ),
        )
        val decrypt: (String?) -> String = { value ->
            when (value) {
                "wrapped-key" -> "sk-secret"
                "wrapped-token" -> "token-secret"
                else -> ""
            }
        }

        val (providers, connectors) = BackupSnapshotRules.extractSecrets(records, decrypt)

        assertEquals(mapOf("provider-1" to "sk-secret"), providers)
        assertEquals(mapOf("connector-1" to "token-secret"), connectors)
    }

    @Test
    fun validateRestorableRecordsRejectsMalformedProviderOrConnectorJson() {
        val valid = listOf(
            BackupRecord("provider", "p1", """{"id":"p1","apiKeyEncrypted":null}""", 1L),
            BackupRecord("connector", "c1", """{"id":"c1"}""", 2L),
            BackupRecord("project", "x1", "not json", 3L),
        )
        // Non-secret kinds may still be carried unchanged.
        BackupSnapshotRules.validateRestorableRecords(valid)

        val providerError = assertThrows(IllegalArgumentException::class.java) {
            BackupSnapshotRules.validateRestorableRecords(
                listOf(BackupRecord("provider", "broken", "not json", 4L)),
            )
        }
        assertEquals(
            BackupSnapshotRules.CORRUPT_SECRET_RECORD_MESSAGE,
            providerError.message,
        )

        val connectorError = assertThrows(IllegalArgumentException::class.java) {
            BackupSnapshotRules.validateRestorableRecords(
                listOf(BackupRecord("connector", "broken", "[]", 5L)),
            )
        }
        assertEquals(
            BackupSnapshotRules.CORRUPT_SECRET_RECORD_MESSAGE,
            connectorError.message,
        )
    }

    @Test
    fun folderNameFromDocumentIdUsesLastPathSegment() {
        assertEquals(
            "PocketCode",
            BackupSnapshotRules.folderNameFromDocumentId("primary:Documents/PocketCode"),
        )
        assertEquals(
            "Backup folder",
            BackupSnapshotRules.folderNameFromDocumentId("primary:"),
        )
        assertEquals(
            "custom",
            BackupSnapshotRules.folderNameFromDocumentId("custom"),
        )
    }

    @Test
    fun readableErrorMessageFallsBackWhenMessageIsBlank() {
        assertEquals("fallback", readableErrorMessage(RuntimeException(), "fallback"))
        assertEquals("fallback", readableErrorMessage(RuntimeException("   "), "fallback"))
        assertEquals("Backup too large.", readableErrorMessage(RuntimeException("Backup too large."), "fallback"))
        assertEquals("boom", readableErrorMessage(RuntimeException("boom"), "fallback"))
    }

    @Test
    fun dirtyMarkerIsOnlyClearedWhenSyncGenerationIsUnchanged() {
        assertEquals(true, shouldClearDirtyAtCommit(snapshotGeneration = 3L, currentGeneration = 3L))
        assertEquals(false, shouldClearDirtyAtCommit(snapshotGeneration = 3L, currentGeneration = 4L))
        assertEquals(false, shouldClearDirtyAtCommit(snapshotGeneration = 0L, currentGeneration = 1L))
    }

    @Test
    fun setupIsRejectedWhileRestoreIsInProgress() {
        requireNoRestoreInProgress(false)

        val error = assertThrows(IllegalArgumentException::class.java) {
            requireNoRestoreInProgress(true)
        }
        assertEquals(
            "A restore is in progress. Restart the app before setting up backup.",
            error.message,
        )
    }

    @Test
    fun deleteBackupRequiresAConfiguredFolder() {
        assertEquals("content://folder", requireBackupFolderForDelete("content://folder"))

        val error = assertThrows(IllegalArgumentException::class.java) {
            requireBackupFolderForDelete(null)
        }
        assertEquals("No device backup is configured on this device.", error.message)

        val blankError = assertThrows(IllegalArgumentException::class.java) {
            requireBackupFolderForDelete("   ")
        }
        assertEquals("No device backup is configured on this device.", blankError.message)
    }

    @Test
    fun fullClearReportsUnknownRemainingBackupWhenNoFolderIsConfigured() {
        assertEquals(
            FullClearBackupAction.DELETE_CONFIGURED,
            fullClearBackupAction("content://folder", enabled = false),
        )
        assertEquals(
            FullClearBackupAction.DELETE_CONFIGURED,
            fullClearBackupAction("content://folder", enabled = true),
        )
        assertEquals(
            FullClearBackupAction.FAIL_INCOMPLETE_CONFIG,
            fullClearBackupAction(null, enabled = true),
        )
        assertEquals(
            FullClearBackupAction.UNKNOWN_REMAINS,
            fullClearBackupAction(null, enabled = false),
        )
        assertEquals(
            FullClearBackupAction.UNKNOWN_REMAINS,
            fullClearBackupAction("   ", enabled = false),
        )
    }

    @Test
    fun boundedReaderRejectsOversizedInput() {
        val exact = ByteArray(10) { index -> (index + 1).toByte() }
        assertArrayEquals(exact, readBoundedBytes(ByteArrayInputStream(exact), 10))

        val error = assertThrows(IOException::class.java) {
            readBoundedBytes(ByteArrayInputStream(ByteArray(11)), 10)
        }
        assertEquals("The backup file is too large.", error.message)

        assertArrayEquals(ByteArray(0), readBoundedBytes(ByteArrayInputStream(ByteArray(0)), 10))
    }
}
