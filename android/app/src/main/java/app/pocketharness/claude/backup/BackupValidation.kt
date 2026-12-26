package app.pocketharness.claude.backup

object BackupValidation {

    const val MIN_PASSPHRASE_LENGTH = 8

    private const val PASSPHRASE_ERROR = "Backup passphrase must be at least 8 characters."
    private const val SETUP_EXISTS_ERROR =
        "A backup already exists in this folder. Restore it or replace it explicitly."

    fun validatePassphrase(passphrase: String?): String {
        if (passphrase == null || passphrase.length < MIN_PASSPHRASE_LENGTH) {
            throw IllegalArgumentException(PASSPHRASE_ERROR)
        }
        return passphrase
    }

    fun requireSetupAllowed(hasExistingBackup: Boolean, replaceExisting: Boolean) {
        if (hasExistingBackup && !replaceExisting) {
            throw IllegalArgumentException(SETUP_EXISTS_ERROR)
        }
    }
}
