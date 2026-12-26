package app.pocketharness.claude.backup

internal enum class FolderGrantDecision { READ_WRITE, REJECT_PARTIAL }

internal object BackupPluginRules {

    const val READ_WRITE_GRANT_ERROR =
        "Could not keep read/write access to the backup folder."

    /**
     * Decides how to handle the URI grant flags reported by the SAF tree picker.
     *
     * - Both read and write reported, or neither reported (provider quirk): persist
     *   read/write flags. When neither was actually granted, the take call throws and
     *   is surfaced as [READ_WRITE_GRANT_ERROR].
     * - Only one of read/write reported: reject explicitly instead of persisting a
     *   grant that can never support backup writes.
     */
    fun decideFolderGrant(grantedRead: Boolean, grantedWrite: Boolean): FolderGrantDecision =
        if (grantedRead != grantedWrite) {
            FolderGrantDecision.REJECT_PARTIAL
        } else {
            FolderGrantDecision.READ_WRITE
        }
}
