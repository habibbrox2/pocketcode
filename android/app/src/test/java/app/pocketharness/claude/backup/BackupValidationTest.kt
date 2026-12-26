package app.pocketharness.claude.backup

import org.junit.Assert.assertEquals
import org.junit.Assert.assertThrows
import org.junit.Test

class BackupValidationTest {

    @Test
    fun nullPassphraseIsRejected() {
        val error = assertThrows(IllegalArgumentException::class.java) {
            BackupValidation.validatePassphrase(null)
        }
        assertEquals("Backup passphrase must be at least 8 characters.", error.message)
    }

    @Test
    fun sevenCharacterPassphraseIsRejected() {
        val error = assertThrows(IllegalArgumentException::class.java) {
            BackupValidation.validatePassphrase("1234567")
        }
        assertEquals("Backup passphrase must be at least 8 characters.", error.message)
    }

    @Test
    fun eightCharacterUnicodeAndSpacePassphraseIsReturnedUnchanged() {
        val exact = "12345678"
        assertEquals(exact, BackupValidation.validatePassphrase(exact))

        val unicode = "✓\u00e9 pass!"
        assertEquals(8, unicode.length)
        assertEquals(unicode, BackupValidation.validatePassphrase(unicode))

        val withSpaces = "  spaced  "
        assertEquals(withSpaces, BackupValidation.validatePassphrase(withSpaces))
    }

    @Test
    fun existingBackupWithoutReplaceIsRejected() {
        val error = assertThrows(IllegalArgumentException::class.java) {
            BackupValidation.requireSetupAllowed(hasExistingBackup = true, replaceExisting = false)
        }
        assertEquals(
            "A backup already exists in this folder. Restore it or replace it explicitly.",
            error.message,
        )
    }

    @Test
    fun existingBackupWithReplaceIsAllowed() {
        BackupValidation.requireSetupAllowed(hasExistingBackup = true, replaceExisting = true)
    }

    @Test
    fun noExistingBackupIsAllowed() {
        BackupValidation.requireSetupAllowed(hasExistingBackup = false, replaceExisting = false)
        BackupValidation.requireSetupAllowed(hasExistingBackup = false, replaceExisting = true)
    }
}
