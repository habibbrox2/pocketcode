package app.pocketharness.claude.local

import android.content.Context
import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyProperties
import android.util.Base64
import app.pocketharness.claude.backup.BackupRuntime
import java.security.KeyStore
import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale
import java.util.TimeZone
import java.util.UUID
import javax.crypto.Cipher
import javax.crypto.KeyGenerator
import javax.crypto.SecretKey
import javax.crypto.spec.GCMParameterSpec
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonObjectBuilder
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.booleanOrNull
import kotlinx.serialization.json.buildJsonArray
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.contentOrNull
import kotlinx.serialization.json.doubleOrNull
import kotlinx.serialization.json.intOrNull
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.put

val localJson = Json { ignoreUnknownKeys = true; encodeDefaults = true; explicitNulls = false }

fun newId(): String = UUID.randomUUID().toString()

fun nowIso(): String = SimpleDateFormat("yyyy-MM-dd'T'HH:mm:ss.SSS'Z'", Locale.US).apply {
    timeZone = TimeZone.getTimeZone("UTC")
}.format(Date())

fun JsonObject.str(key: String, fallback: String = ""): String =
    (this[key] as? JsonPrimitive)?.contentOrNull ?: fallback

fun JsonObject.strOrNull(key: String): String? {
    val value = this[key] ?: return null
    if (value is JsonNull) return null
    return (value as? JsonPrimitive)?.contentOrNull
}

fun JsonObject.bool(key: String, fallback: Boolean = false): Boolean =
    (this[key] as? JsonPrimitive)?.booleanOrNull ?: fallback

fun JsonObject.int(key: String, fallback: Int = 0): Int =
    (this[key] as? JsonPrimitive)?.intOrNull ?: fallback

fun JsonObject.double(key: String, fallback: Double = 0.0): Double =
    (this[key] as? JsonPrimitive)?.doubleOrNull ?: fallback

fun JsonObject.obj(key: String): JsonObject? = this[key] as? JsonObject

fun JsonObject.arr(key: String): JsonArray? = this[key] as? JsonArray

fun JsonObject.strList(key: String): List<String> =
    (this[key] as? JsonArray)?.mapNotNull { (it as? JsonPrimitive)?.contentOrNull } ?: emptyList()

fun JsonObjectBuilder.putNullable(key: String, value: String?) {
    if (value == null) put(key, JsonNull) else put(key, JsonPrimitive(value))
}

fun parseJsonObject(text: String): JsonObject = localJson.parseToJsonElement(text).jsonObject

object SecretBox {
    private const val ALIAS = "pocketcode-local-secrets"
    private const val TRANSFORMATION = "AES/GCM/NoPadding"

    private fun key(): SecretKey {
        val store = KeyStore.getInstance("AndroidKeyStore").apply { load(null) }
        val existing = store.getKey(ALIAS, null) as? SecretKey
        if (existing != null) return existing
        val generator = KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, "AndroidKeyStore")
        generator.init(
            KeyGenParameterSpec.Builder(ALIAS, KeyProperties.PURPOSE_ENCRYPT or KeyProperties.PURPOSE_DECRYPT)
                .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
                .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
                .build(),
        )
        return generator.generateKey()
    }

    fun encrypt(value: String): String? {
        if (value.isBlank()) return null
        val cipher = Cipher.getInstance(TRANSFORMATION)
        cipher.init(Cipher.ENCRYPT_MODE, key())
        val iv = Base64.encodeToString(cipher.iv, Base64.NO_WRAP)
        val payload = Base64.encodeToString(cipher.doFinal(value.toByteArray(Charsets.UTF_8)), Base64.NO_WRAP)
        return "v1.$iv.$payload"
    }

    fun decrypt(value: String?): String {
        if (value.isNullOrBlank()) return ""
        return try {
            val parts = value.split(".")
            if (parts.size != 3 || parts[0] != "v1") return ""
            val cipher = Cipher.getInstance(TRANSFORMATION)
            cipher.init(Cipher.DECRYPT_MODE, key(), GCMParameterSpec(128, Base64.decode(parts[1], Base64.NO_WRAP)))
            String(cipher.doFinal(Base64.decode(parts[2], Base64.NO_WRAP)), Charsets.UTF_8)
        } catch (_: Exception) {
            ""
        }
    }
}

fun secretHint(value: String?): String? {
    val clean = value?.trim().orEmpty()
    return if (clean.isNotEmpty()) "••••${clean.takeLast(4)}" else null
}

data class LocalProviderConnection(
    val id: String,
    val name: String,
    val protocol: String,
    val baseUrl: String,
    val model: String,
    val apiKey: String,
    val maxTokens: Int,
    val temperature: Double,
)

class LocalStore(context: Context) {
    val dao: RecordDao = LocalDatabase.get(context).records()

    suspend fun list(kind: String): List<JsonObject> = dao.list(kind).map { parseJsonObject(it.json) }
    suspend fun get(kind: String, id: String): JsonObject? = dao.get(kind, id)?.let { parseJsonObject(it.json) }
    suspend fun put(kind: String, id: String, value: JsonObject) {
        BackupRuntime.mutate {
            dao.upsert(RecordEntity(kind, id, value.toString()))
        }
    }
    suspend fun delete(kind: String, id: String) {
        BackupRuntime.mutate {
            dao.delete(kind, id)
        }
    }
    suspend fun clear(kind: String) {
        BackupRuntime.mutate {
            dao.clear(kind)
        }
    }
    suspend fun clearSessions() {
        BackupRuntime.mutate {
            dao.clearSessions()
        }
    }

    private val defaultPreferences = buildJsonObject {
        put("haptics", true)
        put("fullScreen", false)
        put("appLock", false)
        put("connectorDiscovery", true)
        put("webSearch", false)
        put("exaSearch", false)
        put("exaApiKey", "")
        put("imageTools", false)
        put("pdfTools", true)
        put("dataTools", true)
        put("searchApiTools", false)
        put("voiceTools", false)
        put("sqlTools", false)
        put("sqlConnectionString", "")
        put("braveApiKey", "")
        put("tavilyApiKey", "")
        put("serperApiKey", "")
        put("firecrawlApiKey", "")
        put("serpapiApiKey", "")
        put("openWeatherApiKey", "")
        put("giphyApiKey", "")
        put("unsplashApiKey", "")
        put("elevenLabsApiKey", "")
        put("cartesiaApiKey", "")
        put("codeSandboxApiKey", "")
        put("searxngUrl", "")
        put("firecrawlBaseUrl", "")
        put("inlineVisualizations", true)
        put("fileTools", true)
        put("codeSandbox", false)
        put("pistonRuntime", false)
        put("networkEgress", false)
        put("toolAccess", "auto")
        put("providerRetry", true)
        put("voicePreset", "rounded")
        put("voiceLanguage", "en-US")
        put("speechRate", 1)
        put("voiceApproval", false)
        put("voiceLocked", false)
        put("jarvisWakeWord", false)
        put("dictationLanguage", "auto")
        put("liveTranscript", true)
        put("locationMetadata", false)
        put("deviceRegion", "")
        put("shareContextHistory", true)
        put("memoryEnabled", true)
        put("sensitiveMemory", false)
        put("globalInstructions", "")
    }

    suspend fun preferences(): JsonObject {
        val stored = get("preference", "default") ?: return defaultPreferences
        return JsonObject(defaultPreferences.toMutableMap().apply {
            stored.forEach { (key, value) -> if (key in defaultPreferences) put(key, value) }
        })
    }

    suspend fun updatePreferences(input: JsonObject): JsonObject {
        val current = preferences()
        val merged = current.toMutableMap()
        listOf(
            "haptics", "fullScreen", "appLock", "connectorDiscovery", "webSearch", "exaSearch", "imageTools", "pdfTools", "inlineVisualizations",
            "fileTools", "codeSandbox", "pistonRuntime", "networkEgress", "providerRetry", "voiceApproval", "voiceLocked", "jarvisWakeWord",
            "liveTranscript", "locationMetadata", "shareContextHistory", "memoryEnabled", "sensitiveMemory",
            "dataTools", "searchApiTools", "voiceTools", "sqlTools",
        ).forEach { key ->
            val value = input[key] as? JsonPrimitive
            if (value != null && value.booleanOrNull != null) merged[key] = JsonPrimitive(value.booleanOrNull!!)
        }
        listOf(
            "exaApiKey", "braveApiKey", "tavilyApiKey", "serperApiKey", "firecrawlApiKey", "serpapiApiKey",
            "openWeatherApiKey", "giphyApiKey", "unsplashApiKey", "elevenLabsApiKey", "cartesiaApiKey", "codeSandboxApiKey",
        ).forEach { key ->
            (input[key] as? JsonPrimitive)?.contentOrNull
                ?.trim()?.takeIf { it.length <= 128 && it.none(Char::isWhitespace) }
                ?.let { merged[key] = JsonPrimitive(it) }
        }
        listOf("searxngUrl", "firecrawlBaseUrl").forEach { key ->
            (input[key] as? JsonPrimitive)?.contentOrNull?.trim()?.let { candidate ->
                val valid = candidate.length <= 300 &&
                    candidate.none(Char::isWhitespace) &&
                    try {
                        val parsed = java.net.URL(candidate)
                        parsed.protocol == "http" || parsed.protocol == "https"
                    } catch (error: Exception) {
                        false
                    }
                if (valid) {
                    merged[key] = JsonPrimitive(candidate.removeSuffix("/"))
                } else if (candidate.isEmpty()) {
                    merged[key] = JsonPrimitive("")
                }
            }
        }
        (input["sqlConnectionString"] as? JsonPrimitive)?.contentOrNull?.trim()
            ?.takeIf { it.length <= 1024 && it.none(Char::isWhitespace) && (it.startsWith("postgres://") || it.startsWith("postgresql://")) }
            ?.let { merged["sqlConnectionString"] = JsonPrimitive(it) }
        listOf("toolAccess", "voicePreset", "voiceLanguage", "dictationLanguage").forEach { key ->
            (input[key] as? JsonPrimitive)?.contentOrNull?.takeIf { it.length <= 80 }?.let { merged[key] = JsonPrimitive(it) }
        }
        (input["speechRate"] as? JsonPrimitive)?.doubleOrNull?.let { merged["speechRate"] = JsonPrimitive(it.coerceIn(0.5, 2.0)) }
        (input["globalInstructions"] as? JsonPrimitive)?.contentOrNull?.takeIf { it.length <= 12_000 }?.let { merged["globalInstructions"] = JsonPrimitive(it) }
        (input["deviceRegion"] as? JsonPrimitive)?.contentOrNull?.takeIf { it.length <= 100 }?.let { merged["deviceRegion"] = JsonPrimitive(it) }
        val result = JsonObject(merged)
        put("preference", "default", result)
        return result
    }

    suspend fun ensureSeed() {
        if (get("preference", "default") == null) put("preference", "default", defaultPreferences)
        if (get("catalog", "seeded-v2") != null) return
        // First run (or an older install that never got past first run) starts
        // with a starter project so the app opens directly into a chat
        // session; buildBootstrap creates that first session automatically.
        // The v2 marker keeps this one-time: deleting every project later
        // lands on a project-less standalone chat session, by design.
        if (list("project").isEmpty()) {
            val projectId = newId()
            val timestamp = nowIso()
            val slug = "my-project-${projectId.take(6)}"
            put("project", projectId, buildJsonObject {
                put("id", projectId)
                put("name", "My project")
                put("slug", slug)
                put("rootPath", "/workspace/$slug")
                put("description", "Your first Pocket Code project. Ask the agent to inspect or edit the files here, or connect a provider in Settings to start building.")
                put("isPinned", false)
                put("createdAt", timestamp)
                put("updatedAt", timestamp)
            })
            seedFile(
                projectId,
                "README.md",
                "# My project\n\nWelcome to Pocket Code. This starter project is yours to rename, delete, or fill with real work.\n\n## Next steps\n\n1. Connect an AI provider in Settings (API key + model).\n2. Start a chat and ask the agent to inspect the workspace.\n3. Create a new project whenever you want a separate codebase.\n",
            )
        }
        put("catalog", "seeded-v2", buildJsonObject { put("at", nowIso()) })
    }

    private suspend fun seedFile(projectId: String, path: String, content: String) {
        val id = newId()
        put("file", id, buildJsonObject {
            put("id", id)
            put("projectId", projectId)
            put("path", path)
            put("content", content)
            put("createdAt", nowIso())
            put("updatedAt", nowIso())
        })
    }

    fun providerDto(row: JsonObject): JsonObject = buildJsonObject {
        put("id", row.str("id"))
        put("name", row.str("name"))
        put("protocol", row.str("protocol", "openai"))
        put("baseUrl", row.str("baseUrl"))
        put("model", row.str("model"))
        put("hasKey", !row.strOrNull("apiKeyEncrypted").isNullOrBlank())
        if (row.strOrNull("keyHint") != null) put("keyHint", row.strOrNull("keyHint")) else put("keyHint", JsonNull)
        put("isActive", row.bool("isActive"))
        put("maxTokens", row.int("maxTokens", 4096))
        put("temperature", row.double("temperature", 0.2))
        if (row.strOrNull("lastTestStatus") != null) put("lastTestStatus", row.strOrNull("lastTestStatus")) else put("lastTestStatus", JsonNull)
        if (row.strOrNull("lastTestError") != null) put("lastTestError", row.strOrNull("lastTestError")) else put("lastTestError", JsonNull)
        if (row.strOrNull("lastTestedAt") != null) put("lastTestedAt", row.strOrNull("lastTestedAt")) else put("lastTestedAt", JsonNull)
    }

    fun connection(row: JsonObject): LocalProviderConnection = LocalProviderConnection(
        id = row.str("id"),
        name = row.str("name"),
        protocol = if (row.str("protocol") == "anthropic") "anthropic" else "openai",
        baseUrl = row.str("baseUrl"),
        model = row.str("model"),
        apiKey = SecretBox.decrypt(row.strOrNull("apiKeyEncrypted")),
        maxTokens = row.int("maxTokens", 4096),
        temperature = row.double("temperature", 0.2),
    )

    fun fileDto(row: JsonObject): JsonObject = buildJsonObject {
        put("id", row.str("id"))
        put("projectId", row.str("projectId"))
        put("path", row.str("path"))
        put("content", row.str("content"))
        put("updatedAt", row.str("updatedAt"))
    }

    fun projectDto(project: JsonObject, files: List<JsonObject>): JsonObject = buildJsonObject {
        put("id", project.str("id"))
        put("name", project.str("name"))
        put("slug", project.str("slug"))
        put("rootPath", project.str("rootPath"))
        put("description", project.str("description"))
        put("isPinned", project.bool("isPinned"))
        put("files", buildJsonArray { files.sortedBy { it.str("path") }.forEach { add(fileDto(it)) } })
    }

    fun messageDto(row: JsonObject): JsonObject = buildJsonObject {
        put("id", row.str("id"))
        put("sessionId", row.str("sessionId"))
        if (row.strOrNull("runId") != null) put("runId", row.strOrNull("runId")) else put("runId", JsonNull)
        put("role", row.str("role", "tool"))
        put("content", row.str("content"))
        if (row.strOrNull("toolName") != null) put("toolName", row.strOrNull("toolName")) else put("toolName", JsonNull)
        if (row.strOrNull("providerCallId") != null) put("providerCallId", row.strOrNull("providerCallId")) else put("providerCallId", JsonNull)
        put("toolInput", row["toolInput"] ?: JsonNull)
        if (row.strOrNull("toolOutput") != null) put("toolOutput", row.strOrNull("toolOutput")) else put("toolOutput", JsonNull)
        put("attachments", row["attachments"] ?: JsonNull)
        put("status", row.str("status", "complete"))
        put("sequence", row.int("sequence"))
        put("createdAt", row.str("createdAt"))
    }

    fun runDto(row: JsonObject): JsonObject = buildJsonObject {
        put("id", row.str("id"))
        put("sessionId", row.str("sessionId"))
        put("status", row.str("status"))
        put("model", row.str("model"))
        put("steps", row.int("steps"))
        put("inputTokens", row.int("inputTokens"))
        put("outputTokens", row.int("outputTokens"))
        put("durationMs", row.int("durationMs"))
        if (row.strOrNull("error") != null) put("error", row.strOrNull("error")) else put("error", JsonNull)
        put("startedAt", row.str("startedAt"))
        if (row.strOrNull("completedAt") != null) put("completedAt", row.strOrNull("completedAt")) else put("completedAt", JsonNull)
    }

    fun actionDto(row: JsonObject): JsonObject = buildJsonObject {
        put("id", row.str("id"))
        put("runId", row.str("runId"))
        put("sessionId", row.str("sessionId"))
        if (row.strOrNull("messageId") != null) put("messageId", row.strOrNull("messageId")) else put("messageId", JsonNull)
        put("providerCallId", row.str("providerCallId"))
        put("toolName", row.str("toolName"))
        put("input", row["input"] ?: buildJsonObject { })
        if (row.strOrNull("path") != null) put("path", row.strOrNull("path")) else put("path", JsonNull)
        put("diff", row.str("diff"))
        put("status", row.str("status"))
        if (row.strOrNull("result") != null) put("result", row.strOrNull("result")) else put("result", JsonNull)
        put("createdAt", row.str("createdAt"))
    }

    fun sessionDto(row: JsonObject, extras: JsonObject = buildJsonObject { }): JsonObject = buildJsonObject {
        put("id", row.str("id"))
        if (row.strOrNull("projectId") != null) put("projectId", row.str("projectId")) else put("projectId", JsonNull)
        if (row.strOrNull("providerId") != null) put("providerId", row.strOrNull("providerId")) else put("providerId", JsonNull)
        put("title", row.str("title"))
        put("model", row.str("model"))
        put("systemPrompt", row.str("systemPrompt"))
        put("maxSteps", row.int("maxSteps", 8))
        put("status", row.str("status", "idle"))
        put("createdAt", row.str("createdAt"))
        put("updatedAt", row.str("updatedAt"))
        extras.forEach { (key, value) -> put(key, value) }
    }
}
