package app.pocketharness.claude.backup

import app.pocketharness.claude.local.parseJsonObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertThrows
import org.junit.Assert.assertTrue
import org.junit.Test

class BackupPayloadTest {

    @Test
    fun encodeDecodeRoundTripsAllFields() {
        val records = listOf(
            BackupRecord(
                kind = "project",
                id = "project-1",
                json = """{"id":"project-1","name":"Unicode ✓ \u00e9 \"quoted\"\nline"}""",
                updatedAt = 1_700_000_000_123L,
            ),
            BackupRecord(
                kind = "provider",
                id = "provider-1",
                json = """{"id":"provider-1","name":"OpenAI","apiKeyEncrypted":null}""",
                updatedAt = 1_700_000_001_456L,
            ),
            BackupRecord(
                kind = "run",
                id = "run-1",
                json = """{"id":"run-1","status":"completed"}""",
                updatedAt = 1_700_000_002_789L,
            ),
        )
        val providerSecrets = mapOf("provider-1" to "sk-secret-\u2713", "provider-2" to "")
        val connectorSecrets = mapOf("connector-1" to "token-value")
        val clientPreferences = mapOf(
            "pocketcode_theme" to "dark",
            "pocketcode_ui" to """{"sidebar":true,"label":"caf\u00e9"}""",
            "empty" to "",
        )
        val createdAt = "2026-12-26T10:20:30.000Z"
        val appVersion = "1.4.2"

        val payload = BackupPayload.encode(
            records = records,
            providerSecrets = providerSecrets,
            connectorSecrets = connectorSecrets,
            clientPreferences = clientPreferences,
            createdAt = createdAt,
            appVersion = appVersion,
        )
        val decoded = BackupPayload.decode(payload)

        assertEquals(BackupPayload.FORMAT_VERSION, decoded.formatVersion)
        assertEquals(createdAt, decoded.createdAt)
        assertEquals(appVersion, decoded.appVersion)
        assertEquals(records, decoded.records)
        assertEquals(providerSecrets, decoded.providerSecrets)
        assertEquals(connectorSecrets, decoded.connectorSecrets)
        assertEquals(clientPreferences, decoded.clientPreferences)
    }

    @Test
    fun encodeUsesPinnedJsonFieldNames() {
        val payload = BackupPayload.encode(
            records = listOf(BackupRecord("project", "p1", """{"id":"p1"}""", 42L)),
            providerSecrets = mapOf("prov" to "secret"),
            connectorSecrets = mapOf("conn" to "token"),
            clientPreferences = mapOf("pref" to "value"),
            createdAt = "2026-12-26T00:00:00.000Z",
            appVersion = "1.0.0",
        )

        val root = parseJsonObject(payload.toString(Charsets.UTF_8))

        assertEquals(
            setOf(
                "formatVersion",
                "createdAt",
                "appVersion",
                "records",
                "providerSecrets",
                "connectorSecrets",
                "clientPreferences",
            ),
            root.keys,
        )
        val record = parseJsonObject(root["records"].toString().removeSurrounding("[", "]"))
        assertEquals(setOf("kind", "id", "json", "updatedAt"), record.keys)
        assertTrue(payload.toString(Charsets.UTF_8).contains("\"formatVersion\":1"))
    }

    @Test
    fun decodeRejectsUnsupportedVersionAndMalformedPayload() {
        val unsupported = """{"formatVersion":2,"createdAt":"x","appVersion":"1","records":[],"providerSecrets":{},"connectorSecrets":{},"clientPreferences":{}}"""
            .toByteArray(Charsets.UTF_8)
        val versionError = assertThrows(BackupPayloadException::class.java) {
            BackupPayload.decode(unsupported)
        }
        assertEquals("Unsupported backup format.", versionError.message)

        val malformedError = assertThrows(BackupPayloadException::class.java) {
            BackupPayload.decode("not json".toByteArray(Charsets.UTF_8))
        }
        assertEquals("Unsupported backup format.", malformedError.message)

        val wrongRootError = assertThrows(BackupPayloadException::class.java) {
            BackupPayload.decode("[]".toByteArray(Charsets.UTF_8))
        }
        assertEquals("Unsupported backup format.", wrongRootError.message)
    }

    @Test
    fun applySecretsReencryptsProviderKeysAndConnectorTokens() {
        val records = listOf(
            BackupRecord(
                kind = "provider",
                id = "provider-1",
                json = """{"id":"provider-1","name":"OpenAI","apiKeyEncrypted":"old"}""",
                updatedAt = 100L,
            ),
            BackupRecord(
                kind = "provider",
                id = "provider-missing",
                json = """{"id":"provider-missing","name":"NoKey","apiKeyEncrypted":"old"}""",
                updatedAt = 101L,
            ),
            BackupRecord(
                kind = "provider",
                id = "provider-blank-secret",
                json = """{"id":"provider-blank-secret","apiKeyEncrypted":"old"}""",
                updatedAt = 102L,
            ),
            BackupRecord(
                kind = "provider",
                id = "provider-null-encrypt",
                json = """{"id":"provider-null-encrypt","apiKeyEncrypted":"old"}""",
                updatedAt = 103L,
            ),
            BackupRecord(
                kind = "connector",
                id = "connector-1",
                json = """{"id":"connector-1","name":"GitHub","tokenEncrypted":"old"}""",
                updatedAt = 104L,
            ),
            BackupRecord(
                kind = "connector",
                id = "connector-missing",
                json = """{"id":"connector-missing","tokenEncrypted":"old"}""",
                updatedAt = 105L,
            ),
            BackupRecord(
                kind = "project",
                id = "provider-1",
                json = """{"id":"provider-1","name":"Project"}""",
                updatedAt = 106L,
            ),
        )
        val encryptedInputs = mutableListOf<String>()
        val encrypt: (String) -> String? = { plain ->
            encryptedInputs += plain
            when (plain) {
                "secret-key" -> "wrapped-key"
                "token-value" -> "wrapped-token"
                else -> null
            }
        }

        val result = BackupPayload.applySecrets(
            records = records,
            providerSecrets = mapOf(
                "provider-1" to "secret-key",
                "provider-blank-secret" to "   ",
                "provider-null-encrypt" to "unused-secret",
            ),
            connectorSecrets = mapOf("connector-1" to "token-value"),
            encrypt = encrypt,
        )

        assertEquals(records.size, result.size)
        assertEquals(
            listOf("secret-key", "unused-secret", "token-value"),
            encryptedInputs,
        )

        val provider1 = parseJsonObject(result[0].json)
        assertEquals("\"wrapped-key\"", provider1["apiKeyEncrypted"].toString())
        assertEquals("\"OpenAI\"", provider1["name"].toString())
        assertEquals("provider", result[0].kind)
        assertEquals("provider-1", result[0].id)
        assertEquals(100L, result[0].updatedAt)

        val providerMissing = parseJsonObject(result[1].json)
        assertEquals("null", providerMissing["apiKeyEncrypted"].toString())

        val providerBlank = parseJsonObject(result[2].json)
        assertEquals("null", providerBlank["apiKeyEncrypted"].toString())

        val providerNullEncrypt = parseJsonObject(result[3].json)
        assertEquals("null", providerNullEncrypt["apiKeyEncrypted"].toString())

        val connector1 = parseJsonObject(result[4].json)
        assertEquals("\"wrapped-token\"", connector1["tokenEncrypted"].toString())
        assertEquals("\"GitHub\"", connector1["name"].toString())
        assertEquals("connector", result[4].kind)
        assertEquals(104L, result[4].updatedAt)

        val connectorMissing = parseJsonObject(result[5].json)
        assertEquals("null", connectorMissing["tokenEncrypted"].toString())

        assertEquals(records[6], result[6])
    }

    @Test
    fun applySecretsLeavesMalformedRecordUnchanged() {
        val malformed = BackupRecord("provider", "broken", "not json", 7L)

        val result = BackupPayload.applySecrets(
            records = listOf(malformed),
            providerSecrets = mapOf("broken" to "secret"),
            connectorSecrets = emptyMap(),
            encrypt = { "wrapped" },
        )

        assertEquals(listOf(malformed), result)
    }

    @Test
    fun normalizeRestoredFixesRunningStateButKeepsAwaitingApproval() {
        val nowIso = "2026-12-26T12:00:00.000Z"
        val records = listOf(
            BackupRecord(
                kind = "session",
                id = "session-running",
                json = """{"id":"session-running","status":"running","title":"Running"}""",
                updatedAt = 1L,
            ),
            BackupRecord(
                kind = "session",
                id = "session-idle",
                json = """{"id":"session-idle","status":"idle"}""",
                updatedAt = 2L,
            ),
            BackupRecord(
                kind = "run",
                id = "run-running",
                json = """{"id":"run-running","status":"running","error":null}""",
                updatedAt = 3L,
            ),
            BackupRecord(
                kind = "run",
                id = "run-running-with-error",
                json = """{"id":"run-running-with-error","status":"running","error":"Provider failed"}""",
                updatedAt = 4L,
            ),
            BackupRecord(
                kind = "run",
                id = "run-awaiting",
                json = """{"id":"run-awaiting","status":"awaiting_approval","error":null}""",
                updatedAt = 5L,
            ),
            BackupRecord(
                kind = "run",
                id = "run-completed",
                json = """{"id":"run-completed","status":"completed","completedAt":"2026-12-25T00:00:00.000Z"}""",
                updatedAt = 6L,
            ),
            BackupRecord(
                kind = "project",
                id = "project-1",
                json = """{"id":"project-1","status":"running"}""",
                updatedAt = 7L,
            ),
        )

        val result = BackupPayload.normalizeRestored(records, nowIso)

        assertEquals(records.size, result.size)

        val sessionRunning = parseJsonObject(result[0].json)
        assertEquals("\"idle\"", sessionRunning["status"].toString())
        assertEquals("\"Running\"", sessionRunning["title"].toString())
        assertEquals("session", result[0].kind)
        assertEquals(1L, result[0].updatedAt)

        assertEquals(records[1], result[1])

        val runRunning = parseJsonObject(result[2].json)
        assertEquals("\"failed\"", runRunning["status"].toString())
        assertEquals("\"Interrupted when backup was restored\"", runRunning["error"].toString())
        assertEquals("\"$nowIso\"", runRunning["completedAt"].toString())
        assertEquals("run", result[2].kind)
        assertEquals(3L, result[2].updatedAt)

        val runWithError = parseJsonObject(result[3].json)
        assertEquals("\"failed\"", runWithError["status"].toString())
        assertEquals("\"Provider failed\"", runWithError["error"].toString())
        assertEquals("\"$nowIso\"", runWithError["completedAt"].toString())

        assertEquals(records[4], result[4])
        assertEquals(records[5], result[5])
        assertEquals(records[6], result[6])
    }

    @Test
    fun normalizeRestoredFailsPendingToolActionsForInterruptedRuns() {
        val nowIso = "2026-12-26T12:30:00.000Z"
        val records = listOf(
            BackupRecord(
                kind = "run",
                id = "run-running",
                json = """{"id":"run-running","status":"running","error":null}""",
                updatedAt = 1L,
            ),
            BackupRecord(
                kind = "run",
                id = "run-awaiting",
                json = """{"id":"run-awaiting","status":"awaiting_approval"}""",
                updatedAt = 2L,
            ),
            BackupRecord(
                kind = "run",
                id = "run-completed",
                json = """{"id":"run-completed","status":"completed"}""",
                updatedAt = 3L,
            ),
            BackupRecord(
                kind = "toolAction",
                id = "action-running",
                json = """{"id":"action-running","runId":"run-running","status":"pending","result":null,"resolvedAt":null,"input":{"path":"a.ts"}}""",
                updatedAt = 4L,
            ),
            BackupRecord(
                kind = "toolAction",
                id = "action-resolved",
                json = """{"id":"action-resolved","runId":"run-running","status":"applied","result":"ok","resolvedAt":"2026-12-25T00:00:00.000Z"}""",
                updatedAt = 5L,
            ),
            BackupRecord(
                kind = "toolAction",
                id = "action-awaiting",
                json = """{"id":"action-awaiting","runId":"run-awaiting","status":"pending","result":null,"resolvedAt":null}""",
                updatedAt = 6L,
            ),
            BackupRecord(
                kind = "toolAction",
                id = "action-completed",
                json = """{"id":"action-completed","runId":"run-completed","status":"pending","result":null}""",
                updatedAt = 7L,
            ),
            BackupRecord(
                kind = "toolAction",
                id = "action-malformed",
                json = "not json",
                updatedAt = 8L,
            ),
            BackupRecord(
                kind = "toolAction",
                id = "action-no-run",
                json = """{"id":"action-no-run","status":"pending"}""",
                updatedAt = 9L,
            ),
        )

        val result = BackupPayload.normalizeRestored(records, nowIso)

        assertEquals(records.size, result.size)
        val runRunning = parseJsonObject(result[0].json)
        assertEquals("\"failed\"", runRunning["status"].toString())

        val actionRunning = parseJsonObject(result[3].json)
        assertEquals("\"failed\"", actionRunning["status"].toString())
        assertEquals(
            "\"Interrupted when backup was restored.\"",
            actionRunning["result"].toString(),
        )
        assertEquals("\"$nowIso\"", actionRunning["resolvedAt"].toString())
        assertEquals("\"run-running\"", actionRunning["runId"].toString())
        assertEquals("a.ts", parseJsonObject(actionRunning["input"].toString())["path"].toString().trim('"'))
        assertEquals("toolAction", result[3].kind)
        assertEquals(4L, result[3].updatedAt)

        assertEquals(records[4], result[4])
        assertEquals(records[5], result[5])
        assertEquals(records[6], result[6])
        assertEquals(records[7], result[7])
        assertEquals(records[8], result[8])
    }

    @Test
    fun minimumEncodedSizeIsLowerBoundOfEncodedPayload() {
        val records = listOf(
            BackupRecord("project", "p1", """{"id":"p1","name":"Unicode ✓ \"quoted\""}""", 1L),
            BackupRecord("run", "r1", """{"id":"r1","status":"completed"}""", 2L),
        )
        val providerSecrets = mapOf("prov-1" to "secret-\u2713")
        val connectorSecrets = mapOf("conn-1" to "token")
        val clientPreferences = mapOf("pref" to """{"a":true}""")
        val encoded = BackupPayload.encode(
            records = records,
            providerSecrets = providerSecrets,
            connectorSecrets = connectorSecrets,
            clientPreferences = clientPreferences,
            createdAt = "2026-12-26T00:00:00.000Z",
            appVersion = "1.0.0",
        )
        val minimum = BackupPayload.minimumEncodedSize(
            records,
            providerSecrets,
            connectorSecrets,
            clientPreferences,
        )
        assertTrue("minimum=$minimum encoded=${encoded.size}", minimum > 0L)
        assertTrue("minimum=$minimum encoded=${encoded.size}", minimum <= encoded.size.toLong())
    }

    @Test
    fun encodeAndPrecheckRejectOversizedPayloadWithSameMessage() {
        val bigRecord = BackupRecord("project", "p1", "x".repeat(200), 1L)
        val error = assertThrows(BackupPayloadException::class.java) {
            BackupPayload.encode(
                records = listOf(bigRecord),
                providerSecrets = emptyMap(),
                connectorSecrets = emptyMap(),
                clientPreferences = emptyMap(),
                createdAt = "2026-12-26T00:00:00.000Z",
                appVersion = "1.0.0",
                maxBytes = 64,
            )
        }
        assertEquals("Backup too large.", error.message)

        val fitError = assertThrows(BackupPayloadException::class.java) {
            BackupPayload.requirePayloadFits(
                records = emptyList(),
                providerSecrets = emptyMap(),
                connectorSecrets = mapOf("k" to "v".repeat(200)),
                clientPreferences = emptyMap(),
                maxBytes = 64,
            )
        }
        assertEquals("Backup too large.", fitError.message)

        val prefError = assertThrows(BackupPayloadException::class.java) {
            BackupPayload.requirePayloadFits(
                records = emptyList(),
                providerSecrets = emptyMap(),
                connectorSecrets = emptyMap(),
                clientPreferences = mapOf("pref" to "v".repeat(200)),
                maxBytes = 64,
            )
        }
        assertEquals("Backup too large.", prefError.message)

        // Small payloads still pass the pre-check.
        BackupPayload.requirePayloadFits(
            records = listOf(BackupRecord("p", "p1", "x", 1L)),
            providerSecrets = emptyMap(),
            connectorSecrets = emptyMap(),
            clientPreferences = emptyMap(),
            maxBytes = 1024,
        )
    }

    @Test
    fun normalizeRestoredLeavesMalformedRecordUnchanged() {
        val malformed = BackupRecord("session", "broken", "not json", 9L)

        val result = BackupPayload.normalizeRestored(listOf(malformed), "2026-12-26T00:00:00.000Z")

        assertEquals(listOf(malformed), result)
    }

    @Test
    fun detectsActiveRunsFromRecords() {
        fun session(status: String) = BackupRecord(
            "session",
            "s",
            """{"id":"s","status":"$status"}""",
            1L,
        )

        fun run(status: String) = BackupRecord(
            "run",
            "r",
            """{"id":"r","status":"$status"}""",
            2L,
        )

        val malformedSession = BackupRecord("session", "bad-session", "not json", 3L)
        val malformedRun = BackupRecord("run", "bad-run", "{", 4L)
        val other = BackupRecord("project", "p", """{"status":"running"}""", 5L)

        assertTrue(BackupPayload.hasActiveRuns(listOf(session("running"))))
        assertTrue(BackupPayload.hasActiveRuns(listOf(run("running"))))
        assertTrue(BackupPayload.hasActiveRuns(listOf(run("awaiting_approval"))))

        assertFalse(BackupPayload.hasActiveRuns(emptyList()))
        assertFalse(
            BackupPayload.hasActiveRuns(
                listOf(
                    session("idle"),
                    session("completed"),
                    run("completed"),
                    run("failed"),
                    run("cancelled"),
                    malformedSession,
                    malformedRun,
                    other,
                ),
            ),
        )
    }
}
