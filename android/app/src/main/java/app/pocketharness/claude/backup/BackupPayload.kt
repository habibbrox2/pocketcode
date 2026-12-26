package app.pocketharness.claude.backup

import app.pocketharness.claude.local.localJson
import app.pocketharness.claude.local.parseJsonObject
import app.pocketharness.claude.local.str
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.buildJsonArray
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.intOrNull
import kotlinx.serialization.json.longOrNull
import kotlinx.serialization.json.put

class BackupPayloadException(message: String) : Exception(message)

data class BackupRecord(
    val kind: String,
    val id: String,
    val json: String,
    val updatedAt: Long,
)

data class DecodedBackup(
    val formatVersion: Int,
    val createdAt: String,
    val appVersion: String,
    val records: List<BackupRecord>,
    val providerSecrets: Map<String, String>,
    val connectorSecrets: Map<String, String>,
    val clientPreferences: Map<String, String>,
)

object BackupPayload {

    const val FORMAT_VERSION = 1
    const val TOO_LARGE_MESSAGE = BackupCrypto.TOO_LARGE_MESSAGE

    private const val UNSUPPORTED_MESSAGE = "Unsupported backup format."
    private const val INTERRUPTED_ERROR = "Interrupted when backup was restored"
    private const val INTERRUPTED_ACTION_RESULT = "Interrupted when backup was restored."

    /**
     * Conservative lower bound for the UTF-8 byte size of the JSON produced by
     * [encode]. Never exceeds the real encoded size, so exceeding [maxBytes]
     * here guarantees [encode]/encryption would reject the payload anyway.
     */
    fun minimumEncodedSize(
        records: List<BackupRecord>,
        providerSecrets: Map<String, String>,
        connectorSecrets: Map<String, String>,
        clientPreferences: Map<String, String>,
    ): Long {
        var total = 0L
        for (record in records) {
            total += record.kind.length.toLong() + record.id.length +
                record.json.length + 16L
        }
        total += stringMapSize(providerSecrets)
        total += stringMapSize(connectorSecrets)
        total += stringMapSize(clientPreferences)
        return total
    }

    fun requirePayloadFits(
        records: List<BackupRecord>,
        providerSecrets: Map<String, String>,
        connectorSecrets: Map<String, String>,
        clientPreferences: Map<String, String>,
        maxBytes: Int = BackupCrypto.MAX_PAYLOAD_BYTES,
    ) {
        val minimum = minimumEncodedSize(
            records,
            providerSecrets,
            connectorSecrets,
            clientPreferences,
        )
        if (minimum > maxBytes) {
            throw BackupPayloadException(TOO_LARGE_MESSAGE)
        }
    }

    private fun stringMapSize(map: Map<String, String>): Long {
        var total = 0L
        for ((key, value) in map) {
            total += key.length.toLong() + value.length + 2L
        }
        return total
    }

    fun encode(
        records: List<BackupRecord>,
        providerSecrets: Map<String, String>,
        connectorSecrets: Map<String, String>,
        clientPreferences: Map<String, String>,
        createdAt: String,
        appVersion: String,
        maxBytes: Int = BackupCrypto.MAX_PAYLOAD_BYTES,
    ): ByteArray {
        requirePayloadFits(
            records,
            providerSecrets,
            connectorSecrets,
            clientPreferences,
            maxBytes,
        )
        val root = buildJsonObject {
            put("formatVersion", FORMAT_VERSION)
            put("createdAt", createdAt)
            put("appVersion", appVersion)
            put(
                "records",
                buildJsonArray {
                    records.forEach { record ->
                        add(
                            buildJsonObject {
                                put("kind", record.kind)
                                put("id", record.id)
                                put("json", record.json)
                                put("updatedAt", record.updatedAt)
                            },
                        )
                    }
                },
            )
            put("providerSecrets", buildStringMap(providerSecrets))
            put("connectorSecrets", buildStringMap(connectorSecrets))
            put("clientPreferences", buildStringMap(clientPreferences))
        }
        return encodeJson(root).toByteArray(Charsets.UTF_8)
    }

    fun decode(payload: ByteArray): DecodedBackup {
        val root = try {
            val element = localJson.parseToJsonElement(payload.toString(Charsets.UTF_8))
            element as? JsonObject ?: throw BackupPayloadException(UNSUPPORTED_MESSAGE)
        } catch (e: BackupPayloadException) {
            throw e
        } catch (e: Exception) {
            throw BackupPayloadException(UNSUPPORTED_MESSAGE)
        }
        try {
            val version = (root["formatVersion"] as? JsonPrimitive)
                ?.takeIf { !it.isString }
                ?.intOrNull
            if (version != FORMAT_VERSION) {
                throw BackupPayloadException(UNSUPPORTED_MESSAGE)
            }
            val records = parseRecords(root)
            return DecodedBackup(
                formatVersion = version,
                createdAt = optionalString(root, "createdAt"),
                appVersion = optionalString(root, "appVersion"),
                records = records,
                providerSecrets = parseStringMap(root["providerSecrets"]),
                connectorSecrets = parseStringMap(root["connectorSecrets"]),
                clientPreferences = parseStringMap(root["clientPreferences"]),
            )
        } catch (e: BackupPayloadException) {
            throw e
        } catch (e: Exception) {
            throw BackupPayloadException(UNSUPPORTED_MESSAGE)
        }
    }

    fun applySecrets(
        records: List<BackupRecord>,
        providerSecrets: Map<String, String>,
        connectorSecrets: Map<String, String>,
        encrypt: (String) -> String?,
    ): List<BackupRecord> = records.map { record ->
        when (record.kind) {
            "provider" -> applySecret(record, "apiKeyEncrypted", providerSecrets[record.id], encrypt)
            "connector" -> applySecret(record, "tokenEncrypted", connectorSecrets[record.id], encrypt)
            else -> record
        }
    }

    fun normalizeRestored(records: List<BackupRecord>, nowIso: String): List<BackupRecord> {
        val interruptedRunIds = records.asSequence()
            .filter { it.kind == "run" && statusOf(it) == "running" }
            .map { it.id }
            .toSet()
        return records.map { record ->
            when (record.kind) {
                "session" -> normalizeSession(record)
                "run" -> normalizeRun(record, nowIso)
                "toolAction" -> normalizeToolAction(record, interruptedRunIds, nowIso)
                else -> record
            }
        }
    }

    fun hasActiveRuns(records: List<BackupRecord>): Boolean = records.any { record ->
        when (record.kind) {
            "session" -> statusOf(record) == "running"
            "run" -> statusOf(record).let { it == "running" || it == "awaiting_approval" }
            else -> false
        }
    }

    private fun applySecret(
        record: BackupRecord,
        field: String,
        secret: String?,
        encrypt: (String) -> String?,
    ): BackupRecord {
        val obj = parseJsonOrNull(record.json) ?: return record
        val encrypted = secret
            ?.takeIf { it.isNotBlank() }
            ?.let { encrypt(it) }
            ?.takeIf { it.isNotBlank() }
        val updated = obj.toMutableMap()
        updated[field] = if (encrypted != null) JsonPrimitive(encrypted) else JsonNull
        return record.copy(json = encodeJson(JsonObject(updated)))
    }

    private fun normalizeSession(record: BackupRecord): BackupRecord {
        val obj = parseJsonOrNull(record.json) ?: return record
        if (obj.str("status") != "running") return record
        val updated = obj.toMutableMap()
        updated["status"] = JsonPrimitive("idle")
        return record.copy(json = encodeJson(JsonObject(updated)))
    }

    private fun normalizeRun(record: BackupRecord, nowIso: String): BackupRecord {
        val obj = parseJsonOrNull(record.json) ?: return record
        if (obj.str("status") != "running") return record
        val existingError = (obj["error"] as? JsonPrimitive)
            ?.takeIf { it !is JsonNull }
            ?.content
            ?.takeIf { it.isNotBlank() }
        val updated = obj.toMutableMap()
        updated["status"] = JsonPrimitive("failed")
        updated["error"] = JsonPrimitive(existingError ?: INTERRUPTED_ERROR)
        updated["completedAt"] = JsonPrimitive(nowIso)
        return record.copy(json = encodeJson(JsonObject(updated)))
    }

    /**
     * A snapshot can capture a pending tool action before its run is marked
     * awaiting_approval. Those runs are failed on restore, so their still-pending
     * actions must be closed out too instead of orphaning an unapprovable action.
     */
    private fun normalizeToolAction(
        record: BackupRecord,
        interruptedRunIds: Set<String>,
        nowIso: String,
    ): BackupRecord {
        val obj = parseJsonOrNull(record.json) ?: return record
        if (obj.str("status") != "pending") return record
        if (obj.str("runId") !in interruptedRunIds) return record
        val updated = obj.toMutableMap()
        updated["status"] = JsonPrimitive("failed")
        updated["result"] = JsonPrimitive(INTERRUPTED_ACTION_RESULT)
        updated["resolvedAt"] = JsonPrimitive(nowIso)
        return record.copy(json = encodeJson(JsonObject(updated)))
    }

    private fun statusOf(record: BackupRecord): String {
        val obj = parseJsonOrNull(record.json) ?: return ""
        return obj.str("status")
    }

    private fun parseJsonOrNull(text: String): JsonObject? = try {
        parseJsonObject(text)
    } catch (e: Exception) {
        null
    }

    private fun parseRecords(root: JsonObject): List<BackupRecord> {
        val array = root["records"] as? JsonArray ?: throw BackupPayloadException(UNSUPPORTED_MESSAGE)
        return array.map { element ->
            val obj = element as? JsonObject ?: throw BackupPayloadException(UNSUPPORTED_MESSAGE)
            BackupRecord(
                kind = requireString(obj, "kind"),
                id = requireString(obj, "id"),
                json = requireString(obj, "json"),
                updatedAt = requireLong(obj, "updatedAt"),
            )
        }
    }

    private fun requireString(obj: JsonObject, key: String): String {
        val primitive = obj[key] as? JsonPrimitive ?: throw BackupPayloadException(UNSUPPORTED_MESSAGE)
        if (primitive is JsonNull || !primitive.isString) {
            throw BackupPayloadException(UNSUPPORTED_MESSAGE)
        }
        return primitive.content
    }

    private fun optionalString(obj: JsonObject, key: String): String {
        val value = obj[key] ?: return ""
        val primitive = value as? JsonPrimitive ?: throw BackupPayloadException(UNSUPPORTED_MESSAGE)
        if (primitive is JsonNull) return ""
        if (!primitive.isString) throw BackupPayloadException(UNSUPPORTED_MESSAGE)
        return primitive.content
    }

    private fun requireLong(obj: JsonObject, key: String): Long {
        val primitive = obj[key] as? JsonPrimitive ?: throw BackupPayloadException(UNSUPPORTED_MESSAGE)
        if (primitive is JsonNull || primitive.isString) {
            throw BackupPayloadException(UNSUPPORTED_MESSAGE)
        }
        return primitive.longOrNull ?: throw BackupPayloadException(UNSUPPORTED_MESSAGE)
    }

    private fun parseStringMap(element: JsonElement?): Map<String, String> {
        if (element == null) return emptyMap()
        val obj = element as? JsonObject ?: throw BackupPayloadException(UNSUPPORTED_MESSAGE)
        val result = LinkedHashMap<String, String>(obj.size)
        for ((key, value) in obj) {
            val primitive = value as? JsonPrimitive ?: throw BackupPayloadException(UNSUPPORTED_MESSAGE)
            if (primitive is JsonNull) throw BackupPayloadException(UNSUPPORTED_MESSAGE)
            result[key] = primitive.content
        }
        return result
    }

    private fun buildStringMap(map: Map<String, String>): JsonObject =
        JsonObject(map.mapValues { (_, value) -> JsonPrimitive(value) as JsonElement })

    private fun encodeJson(element: JsonElement): String =
        localJson.encodeToString(JsonElement.serializer(), element)
}
