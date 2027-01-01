package app.pocketharness.claude.local

import java.io.IOException
import java.util.concurrent.TimeUnit
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.buildJsonArray
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody

/**
 * Minimal streamable-HTTP MCP client for the embedded Android server,
 * mirroring the web `src/lib/connectors.ts` RPC behavior: JSON-RPC 2.0 over
 * POST, session id captured from the initialize response header, and both
 * plain-JSON and SSE (`data:` lines) response bodies understood.
 */
object LocalConnectors {
    private val client: OkHttpClient = OkHttpClient.Builder()
        .connectTimeout(15, TimeUnit.SECONDS)
        .readTimeout(60, TimeUnit.SECONDS)
        .writeTimeout(30, TimeUnit.SECONDS)
        .build()

    private val jsonMedia = "application/json; charset=utf-8".toMediaType()

    private data class RpcResult(val payload: JsonObject, val sessionId: String?)

    private fun rpc(
        endpoint: String,
        token: String?,
        method: String,
        params: JsonObject,
        id: Int,
        sessionId: String?,
    ): RpcResult {
        require(endpoint.startsWith("https://") || endpoint.startsWith("http://")) {
            "Connector endpoint must be an http(s) URL."
        }
        val body = buildJsonObject {
            put("jsonrpc", JsonPrimitive("2.0"))
            put("id", id)
            put("method", method)
            put("params", params)
        }.toString()
        val requestBuilder = Request.Builder()
            .url(endpoint)
            .header("content-type", "application/json")
            .header("accept", "application/json, text/event-stream")
            .post(body.toRequestBody(jsonMedia))
        if (!token.isNullOrBlank()) requestBuilder.header("Authorization", "Bearer $token")
        if (!sessionId.isNullOrBlank()) requestBuilder.header("Mcp-Session-Id", sessionId)
        val response = try {
            client.newCall(requestBuilder.build()).execute()
        } catch (error: IOException) {
            throw IllegalStateException("Could not reach the MCP endpoint: ${error.message ?: error.javaClass.simpleName}")
        }
        response.use { resp ->
            val text = resp.body?.string().orEmpty()
            if (!resp.isSuccessful) {
                throw IllegalStateException("MCP endpoint returned HTTP ${resp.code}: ${text.take(300)}")
            }
            val payload = parseRpcBody(text, id)
            val error = payload.obj("error")
            if (error != null) {
                throw IllegalStateException("MCP error (${error.str("code", "?")}): ${error.str("message", "unknown error").take(400)}")
            }
            return RpcResult(payload, resp.header("Mcp-Session-Id") ?: sessionId)
        }
    }

    private fun parseRpcBody(text: String, id: Int): JsonObject {
        val trimmed = text.trim()
        if (trimmed.isEmpty()) throw IllegalStateException("MCP endpoint returned an empty response.")
        if (!trimmed.startsWith("data:")) return parseJsonObject(trimmed)
        var matching: JsonObject? = null
        var fallback: JsonObject? = null
        trimmed.lineSequence()
            .filter { it.startsWith("data:") }
            .map { it.removePrefix("data:").trim() }
            .filter { it.isNotEmpty() && it != "[DONE]" }
            .forEach { data ->
                try {
                    val parsed = parseJsonObject(data)
                    fallback = parsed
                    if (parsed["id"] == JsonPrimitive(id)) matching = parsed
                } catch (_: Exception) {
                    // Ignore non-JSON keep-alive lines.
                }
            }
        return matching ?: fallback ?: throw IllegalStateException("MCP endpoint returned no JSON-RPC message.")
    }

    private fun openSession(endpoint: String, token: String?): Pair<String?, JsonObject?> {
        val initParams = buildJsonObject {
            put("protocolVersion", JsonPrimitive("2025-03-26"))
            put("capabilities", buildJsonObject { })
            put("clientInfo", buildJsonObject {
                put("name", JsonPrimitive("PocketCode Android"))
                put("version", JsonPrimitive("1.0"))
            })
        }
        val initialized = rpc(endpoint, token, "initialize", initParams, 1, null)
        val sessionId = initialized.sessionId
        // Best-effort initialized notification; some servers reject a body on
        // notifications, so failures here are not fatal.
        try {
            val notification = buildJsonObject {
                put("jsonrpc", JsonPrimitive("2.0"))
                put("method", "notifications/initialized")
            }.toString()
            val builder = Request.Builder()
                .url(endpoint)
                .header("content-type", "application/json")
                .header("accept", "application/json, text/event-stream")
                .post(notification.toRequestBody(jsonMedia))
            if (!token.isNullOrBlank()) builder.header("Authorization", "Bearer $token")
            if (!sessionId.isNullOrBlank()) builder.header("Mcp-Session-Id", sessionId)
            client.newCall(builder.build()).execute().use { it.close() }
        } catch (_: Exception) {
            // The session may still be usable for tools/list.
        }
        return sessionId to initialized.payload.obj("result")?.obj("serverInfo")
    }

    fun discoverTools(endpoint: String, token: String?): List<JsonObject> = discover(endpoint, token).tools

    data class Discovery(val tools: List<JsonObject>, val serverInfo: JsonObject?)

    fun discover(endpoint: String, token: String?): Discovery {
        val (sessionId, serverInfo) = openSession(endpoint, token)
        val payload = rpc(endpoint, token, "tools/list", buildJsonObject { }, 2, sessionId).payload
        val tools = payload.obj("result")?.arr("tools") ?: buildJsonArray { }
        val normalized = mutableListOf<JsonObject>()
        for (element in tools) {
            val tool = element as? JsonObject ?: continue
            val name = tool.str("name").trim()
            if (name.isEmpty()) continue
            val annotations = tool.obj("annotations")
            // Match the web normalizer: only an explicit readOnlyHint counts
            // as read-only; everything else requires approval before it runs.
            val readOnly = annotations?.bool("readOnlyHint") ?: false
            normalized.add(buildJsonObject {
                put("name", name)
                put("description", tool.str("description", "Remote MCP tool").trim().ifBlank { "Remote MCP tool" }.take(600))
                put("inputSchema", tool.obj("inputSchema") ?: buildJsonObject {
                    put("type", JsonPrimitive("object"))
                    put("properties", buildJsonObject { })
                })
                put("readOnly", readOnly)
            })
        }
        if (normalized.size > 64) {
            throw IllegalStateException("That MCP server advertises more than 64 tools. Refine the endpoint or connector.")
        }
        return Discovery(normalized, serverInfo)
    }

    fun executeTool(endpoint: String, token: String?, toolName: String, input: JsonObject): String {
        val (sessionId, _) = openSession(endpoint, token)
        val params = buildJsonObject {
            put("name", toolName)
            put("arguments", input)
        }
        val payload = rpc(endpoint, token, "tools/call", params, 3, sessionId).payload
        val result = payload.obj("result") ?: throw IllegalStateException("MCP tool call returned no result.")
        val parts = mutableListOf<String>()
        (result.arr("content") ?: buildJsonArray { }).forEach { element ->
            val part = element as? JsonObject ?: return@forEach
            when (part.str("type", "text")) {
                "text" -> part.str("text").takeIf { it.isNotBlank() }?.let { parts.add(it) }
                "image" -> parts.add("[image returned by remote tool: ${part.str("mimeType", "image")} ${part.str("data").length} chars]")
                "resource" -> {
                    val resource = part.obj("resource")
                    val uriText = resource?.str("uri")?.ifBlank { "(unnamed)" } ?: "(unnamed)"
                    parts.add(resource?.str("text")?.takeIf { it.isNotBlank() } ?: "Remote resource $uriText")
                }
                else -> parts.add(part.toString())
            }
        }
        val text = parts.joinToString("\n").trim()
        if (text.isBlank()) {
            val structured = result["structuredContent"]
            return if (structured != null) structured.toString().take(60_000) else "Remote tool completed without output."
        }
        return text.take(60_000)
    }
}
