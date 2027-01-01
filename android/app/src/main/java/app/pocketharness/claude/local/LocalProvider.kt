package app.pocketharness.claude.local

import java.io.IOException
import java.util.concurrent.TimeUnit
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.buildJsonArray
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.contentOrNull
import kotlinx.serialization.json.intOrNull
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import kotlinx.serialization.json.put
import okhttp3.Call
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody

/** Raised when an in-flight provider request is cancelled by the user. */
class ProviderCancelledException : IllegalStateException("Cancelled by user.")

data class LocalProviderTool(
    val name: String,
    val description: String,
    val inputSchema: JsonObject,
)

data class LocalToolCall(
    val id: String,
    val name: String,
    val input: JsonObject,
)

data class LocalProviderReply(
    val rawMessage: JsonObject,
    val text: String,
    val calls: List<LocalToolCall>,
    val inputTokens: Int,
    val outputTokens: Int,
)

object LocalProviderClient {
    private val http = OkHttpClient.Builder()
        .connectTimeout(20, TimeUnit.SECONDS)
        .readTimeout(90, TimeUnit.SECONDS)
        .writeTimeout(30, TimeUnit.SECONDS)
        .build()
    private val jsonMedia = "application/json; charset=utf-8".toMediaType()

    fun validateBaseUrl(value: String): String {
        val trimmed = value.trim()
        if (!trimmed.startsWith("http://") && !trimmed.startsWith("https://")) {
            throw IllegalArgumentException("Provider URL must use HTTP or HTTPS.")
        }
        return trimmed.trimEnd('/')
    }

    fun endpointFor(connection: LocalProviderConnection): String {
        val base = validateBaseUrl(connection.baseUrl)
        val suffix = if (connection.protocol == "anthropic") "messages" else "chat/completions"
        if (base.endsWith("/$suffix")) return base
        return "$base${if (base.endsWith("/v1")) "" else "/v1"}/$suffix"
    }

    fun modelListUrl(protocol: String, baseUrl: String): String {
        var base = validateBaseUrl(baseUrl)
        base = if (protocol == "anthropic") base.replace(Regex("/messages$"), "") else base.replace(Regex("/chat/completions$"), "")
        val root = if (base.endsWith("/v1")) base else "$base/v1"
        return "$root/models"
    }

    private fun headers(connection: LocalProviderConnection): Map<String, String> {
        val result = mutableMapOf("content-type" to "application/json")
        if (connection.apiKey.isNotBlank()) {
            result["authorization"] = "Bearer ${connection.apiKey}"
            if (connection.protocol == "anthropic") result["x-api-key"] = connection.apiKey
        }
        if (connection.protocol == "anthropic") result["anthropic-version"] = "2023-06-01"
        return result
    }

    private fun execute(
        request: Request,
        credential: String,
        isCancelled: () -> Boolean = { false },
        registerCall: (Call) -> Unit = {},
        unregisterCall: (Call) -> Unit = {},
    ): String {
        val call = http.newCall(request)
        registerCall(call)
        try {
            call.execute().use { response ->
                val body = response.body?.string().orEmpty()
                if (!response.isSuccessful) {
                    var detail = body.take(700)
                    try {
                        val parsed = parseJsonObject(body)
                        val error = parsed["error"]
                        detail = when (error) {
                            is JsonPrimitive -> error.contentOrNull ?: detail
                            is JsonObject -> error.str("message", detail)
                            else -> parsed.str("message", detail)
                        }
                    } catch (_: Exception) {
                        // Keep the plain body preview.
                    }
                    val message = "${response.code} ${response.message}: ${detail.ifBlank { "No error detail returned" }}"
                    throw IllegalStateException(if (credential.isNotBlank()) message.replace(credential, "[redacted]") else message)
                }
                return body
            }
        } catch (error: IOException) {
            if (call.isCanceled() || isCancelled()) throw ProviderCancelledException()
            throw IllegalStateException("Provider request failed: ${error.message ?: "network error"}")
        } finally {
            unregisterCall(call)
        }
    }

    private fun parseArguments(raw: JsonElement?): JsonObject {
        val text = (raw as? JsonPrimitive)?.contentOrNull ?: return buildJsonObject { }
        return try {
            localJson.parseToJsonElement(text).jsonObject
        } catch (_: Exception) {
            buildJsonObject { put("_invalidArguments", text) }
        }
    }

    private fun isBadRequest(message: String): Boolean =
        Regex("(^|\\s)400(\\s|:|$)").containsMatchIn(message)

    private fun rejectsTemperature(message: String): Boolean {
        val mentionsTemperature = message.contains("temperature", ignoreCase = true)
        val rejectsValue = listOf("unsupported", "must be", "not supported", "invalid", "only")
            .any { message.contains(it, ignoreCase = true) }
        return isBadRequest(message) && mentionsTemperature && rejectsValue
    }

    private fun rejectsModeParams(message: String): Boolean =
        isBadRequest(message) && Regex("(thinking|reasoning)", RegexOption.IGNORE_CASE).containsMatchIn(message)

    /**
     * Extra request params for a chat mode, mirroring the web provider:
     * Anthropic extended thinking or OpenAI-compatible reasoning effort.
     * Callers fall back to no mode params if the endpoint rejects them.
     */
    private fun modeParams(protocol: String, mode: String?, maxTokens: Int): JsonObject {
        if (mode != "reasoning") return buildJsonObject { }
        if (protocol == "anthropic") {
            if (maxTokens < 2048) return buildJsonObject { }
            return buildJsonObject {
                put("thinking", buildJsonObject {
                    put("type", "enabled")
                    put("budget_tokens", minOf(8192, maxTokens / 2))
                })
            }
        }
        return buildJsonObject { put("reasoning_effort", "high") }
    }

    private fun post(
        connection: LocalProviderConnection,
        body: JsonObject,
        isCancelled: () -> Boolean = { false },
        registerCall: (Call) -> Unit = {},
        unregisterCall: (Call) -> Unit = {},
    ): String {
        val request = Request.Builder()
            .url(endpointFor(connection))
            .post(body.toString().toRequestBody(jsonMedia))
            .apply { headers(connection).forEach { (key, value) -> header(key, value) } }
            .build()
        return execute(request, connection.apiKey, isCancelled, registerCall, unregisterCall)
    }

    private fun postWithFallbacks(
        connection: LocalProviderConnection,
        buildBody: (includeTemperature: Boolean, includeMode: Boolean) -> JsonObject,
        hasModeParams: Boolean,
        includeTemperature: Boolean,
        isCancelled: () -> Boolean,
        registerCall: (Call) -> Unit,
        unregisterCall: (Call) -> Unit,
    ): String {
        return try {
            post(connection, buildBody(includeTemperature, true), isCancelled, registerCall, unregisterCall)
        } catch (error: IllegalStateException) {
            if (error is ProviderCancelledException || isCancelled()) throw ProviderCancelledException()
            val message = error.message.orEmpty()
            if (hasModeParams && rejectsModeParams(message)) {
                return post(connection, buildBody(includeTemperature, false), isCancelled, registerCall, unregisterCall)
            }
            if (rejectsTemperature(message)) {
                if (!includeTemperature) throw error
                return post(connection, buildBody(false, hasModeParams), isCancelled, registerCall, unregisterCall)
            }
            if (
                hasModeParams && isBadRequest(message) &&
                (message.contains("unsupported", ignoreCase = true) || message.contains("invalid", ignoreCase = true))
            ) {
                return post(connection, buildBody(includeTemperature, false), isCancelled, registerCall, unregisterCall)
            }
            throw error
        }
    }

    fun callProvider(
        connection: LocalProviderConnection,
        system: String,
        messages: JsonArray,
        tools: List<LocalProviderTool> = emptyList(),
        maxTokens: Int = connection.maxTokens,
        temperature: Double = connection.temperature,
        mode: String? = null,
        isCancelled: () -> Boolean = { false },
        registerCall: (Call) -> Unit = {},
        unregisterCall: (Call) -> Unit = {},
    ): LocalProviderReply {
        val extra = modeParams(connection.protocol, mode, maxTokens)
        val hasModeParams = extra.isNotEmpty()
        // Anthropic rejects a custom temperature alongside extended thinking.
        val initialTemperature = !(connection.protocol == "anthropic" && hasModeParams)
        val common: (Boolean, Boolean) -> JsonObject = { includeTemperature, includeMode ->
            buildJsonObject {
                put("model", connection.model)
                put("max_tokens", maxTokens)
                if (includeTemperature && !(connection.protocol == "anthropic" && hasModeParams)) {
                    put("temperature", temperature)
                }
                if (includeMode) extra.forEach { (key, value) -> put(key, value) }
            }
        }
        if (connection.protocol == "anthropic") {
            val body = postWithFallbacks(
                connection,
                { includeTemperature, includeMode ->
                JsonObject(common(includeTemperature, includeMode).toMutableMap().apply {
                    put("system", JsonPrimitive(system))
                    put("messages", messages)
                    if (tools.isNotEmpty()) {
                        put("tools", buildJsonArray {
                            tools.forEach { tool ->
                                add(buildJsonObject {
                                    put("name", tool.name)
                                    put("description", tool.description)
                                    put("input_schema", tool.inputSchema)
                                })
                            }
                        })
                    }
                })
                },
                hasModeParams,
                initialTemperature,
                isCancelled,
                registerCall,
                unregisterCall,
            )
            val data = parseJsonObject(body)
            val blocks = data.arr("content") ?: buildJsonArray { }
            val textParts = mutableListOf<String>()
            val calls = mutableListOf<LocalToolCall>()
            blocks.forEach { element ->
                val block = element as? JsonObject ?: return@forEach
                when (block.str("type")) {
                    "text" -> block.str("text").takeIf { it.isNotBlank() }?.let { textParts.add(it) }
                    "tool_use" -> calls.add(LocalToolCall(
                        id = block.str("id", newId()),
                        name = block.str("name"),
                        input = (block["input"] as? JsonObject) ?: buildJsonObject { },
                    ))
                }
            }
            val usage = data.obj("usage")
            return LocalProviderReply(
                rawMessage = buildJsonObject {
                    put("role", "assistant")
                    put("content", blocks)
                },
                text = textParts.joinToString("\n"),
                calls = calls,
                inputTokens = usage?.int("input_tokens") ?: 0,
                outputTokens = usage?.int("output_tokens") ?: 0,
            )
        }

        val allMessages = buildJsonArray {
            add(buildJsonObject { put("role", "system"); put("content", system) })
            messages.forEach { add(it) }
        }
        val body = postWithFallbacks(
            connection,
            { includeTemperature, includeMode ->
            JsonObject(common(includeTemperature, includeMode).toMutableMap().apply {
                put("messages", allMessages)
                if (tools.isNotEmpty()) {
                    put("tools", buildJsonArray {
                        tools.forEach { tool ->
                            add(buildJsonObject {
                                put("type", "function")
                                put("function", buildJsonObject {
                                    put("name", tool.name)
                                    put("description", tool.description)
                                    put("parameters", tool.inputSchema)
                                })
                            })
                        }
                    })
                    put("tool_choice", JsonPrimitive("auto"))
                }
            })
            },
            hasModeParams,
            initialTemperature,
            isCancelled,
            registerCall,
            unregisterCall,
        )
        val data = parseJsonObject(body)
        val message = data.arr("choices")?.firstOrNull()?.jsonObject?.obj("message")
            ?: throw IllegalStateException("Provider returned no assistant message.")
        val rawCalls = message.arr("tool_calls") ?: buildJsonArray { }
        val calls = rawCalls.mapIndexedNotNull { index, element ->
            val call = element as? JsonObject ?: return@mapIndexedNotNull null
            val function = call.obj("function")
            LocalToolCall(
                id = call.str("id", "call_${System.currentTimeMillis()}_$index"),
                name = function?.str("name").orEmpty(),
                input = parseArguments(function?.get("arguments")),
            )
        }
        val usage = data.obj("usage")
        return LocalProviderReply(
            rawMessage = message,
            text = (message["content"] as? JsonPrimitive)?.contentOrNull.orEmpty(),
            calls = calls,
            inputTokens = usage?.int("prompt_tokens") ?: 0,
            outputTokens = usage?.int("completion_tokens") ?: 0,
        )
    }

    fun testProvider(connection: LocalProviderConnection): JsonObject {
        val started = System.currentTimeMillis()
        val reply = callProvider(
            connection = connection,
            system = "You are a connectivity check. Reply with exactly: CONNECTION_OK",
            messages = buildJsonArray { add(buildJsonObject { put("role", "user"); put("content", "Check this connection.") }) },
            maxTokens = 32,
            temperature = 0.0,
        )
        return buildJsonObject {
            put("latencyMs", (System.currentTimeMillis() - started).toInt())
            put("reply", reply.text.trim().take(120).ifBlank { "Connected (empty response)" })
            put("inputTokens", reply.inputTokens)
            put("outputTokens", reply.outputTokens)
        }
    }

    fun fetchModels(protocol: String, baseUrl: String, apiKey: String): List<String> {
        val headers = mutableMapOf("accept" to "application/json")
        if (apiKey.isNotBlank()) {
            headers["authorization"] = "Bearer $apiKey"
            if (protocol == "anthropic") headers["x-api-key"] = apiKey
        }
        if (protocol == "anthropic") headers["anthropic-version"] = "2023-06-01"
        val request = Request.Builder()
            .url(modelListUrl(protocol, baseUrl))
            .get()
            .apply { headers.forEach { (key, value) -> header(key, value) } }
            .build()
        val body = execute(request, apiKey)
        val data = parseJsonObject(body)
        val rows: JsonArray = (data["data"] as? JsonArray)
            ?: (data["models"] as? JsonArray)
            ?: buildJsonArray { }
        return rows.mapNotNull { element ->
            when (element) {
                is JsonPrimitive -> element.contentOrNull
                is JsonObject -> element.strOrNull("id") ?: element.strOrNull("model") ?: element.strOrNull("name")
                else -> null
            }?.trim()?.takeIf { it.isNotEmpty() }
        }.distinct().sorted()
    }
}
