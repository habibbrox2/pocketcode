package app.pocketharness.claude.local

import android.util.Base64
import app.pocketharness.claude.backup.BackupRuntime
import java.io.ByteArrayInputStream
import java.io.IOException
import java.net.URL
import java.net.URLDecoder
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.TimeUnit
import java.util.zip.InflaterInputStream
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.buildJsonArray
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.contentOrNull
import kotlinx.serialization.json.intOrNull
import kotlinx.serialization.json.put
import okhttp3.Call
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody

val DEFAULT_LOCAL_SYSTEM_PROMPT = """You are Claude Code operating inside a local Android coding harness. Work directly on the user's virtual project with the supplied tools.
Rules:
- Inspect before editing. Use list_files, read_file, search_files, and symbol_outline to ground every change.
- Make focused, complete changes. Prefer patch_file for existing files and write_file for new files or deliberate full rewrites.
- Write and delete operations require explicit human approval. Never claim a mutation succeeded before its tool result confirms it.
- Use run_checks after meaningful edits. It performs static hygiene checks, not a compiler or terminal.
- Keep responses concise on a phone: explain what changed, identify paths, report checks honestly, and mention remaining risks.
- Call one tool at a time when practical. Never repeat a rejected mutation unless the user asks."""

private val MUTATING_TOOLS = setOf("write_file", "patch_file", "delete_file", "generate_image", "create_pdf")

/** Mutations gated by their own capability toggles (imageTools/pdfTools), not fileTools. */
private val MEDIA_MUTATING_TOOL_NAMES = setOf("generate_image", "create_pdf")
private val MEDIA_READ_TOOL_NAMES = setOf("analyze_image", "ocr_image", "read_pdf")

private val BASE_TOOLS: List<LocalProviderTool> = listOf(
    LocalProviderTool(
        "list_files",
        "List project files, optionally filtered by a path prefix. Use this before assuming a path exists.",
        buildJsonObject {
            put("type", "object")
            put("properties", buildJsonObject { put("prefix", buildJsonObject { put("type", "string") }) })
            put("additionalProperties", false)
        },
    ),
    LocalProviderTool(
        "read_file",
        "Read a project file with line numbers. Large files can be read in ranges.",
        buildJsonObject {
            put("type", "object")
            put("properties", buildJsonObject {
                put("path", buildJsonObject { put("type", "string") })
                put("startLine", buildJsonObject { put("type", "integer") })
                put("endLine", buildJsonObject { put("type", "integer") })
            })
            put("required", buildJsonArray { add(JsonPrimitive("path")) })
            put("additionalProperties", false)
        },
    ),
    LocalProviderTool(
        "search_files",
        "Search literal text across project files and return matching lines with their numbers.",
        buildJsonObject {
            put("type", "object")
            put("properties", buildJsonObject {
                put("query", buildJsonObject { put("type", "string") })
                put("prefix", buildJsonObject { put("type", "string") })
                put("caseSensitive", buildJsonObject { put("type", "boolean") })
            })
            put("required", buildJsonArray { add(JsonPrimitive("query")) })
            put("additionalProperties", false)
        },
    ),
    LocalProviderTool(
        "symbol_outline",
        "Extract likely functions, classes, interfaces, types, and exported constants from source files.",
        buildJsonObject {
            put("type", "object")
            put("properties", buildJsonObject { put("path", buildJsonObject { put("type", "string") }) })
            put("additionalProperties", false)
        },
    ),
    LocalProviderTool(
        "run_checks",
        "Run deterministic local checks: merge conflicts, JSON parsing, missing final newlines, trailing whitespace, and long lines. This does not execute a shell.",
        buildJsonObject {
            put("type", "object")
            put("properties", buildJsonObject { put("paths", buildJsonObject { put("type", "array") }) })
            put("additionalProperties", false)
        },
    ),
    LocalProviderTool(
        "write_file",
        "Create a file or replace its complete content. Requires user approval. Prefer patch_file for focused edits.",
        buildJsonObject {
            put("type", "object")
            put("properties", buildJsonObject {
                put("path", buildJsonObject { put("type", "string") })
                put("content", buildJsonObject { put("type", "string") })
                put("createOnly", buildJsonObject { put("type", "boolean") })
            })
            put("required", buildJsonArray { add(JsonPrimitive("path")); add(JsonPrimitive("content")) })
            put("additionalProperties", false)
        },
    ),
    LocalProviderTool(
        "patch_file",
        "Replace exact text in a file. Requires user approval. oldText must match uniquely unless replaceAll is true.",
        buildJsonObject {
            put("type", "object")
            put("properties", buildJsonObject {
                put("path", buildJsonObject { put("type", "string") })
                put("oldText", buildJsonObject { put("type", "string") })
                put("newText", buildJsonObject { put("type", "string") })
                put("replaceAll", buildJsonObject { put("type", "boolean") })
            })
            put("required", buildJsonArray { add(JsonPrimitive("path")); add(JsonPrimitive("oldText")); add(JsonPrimitive("newText")) })
            put("additionalProperties", false)
        },
    ),
    LocalProviderTool(
        "delete_file",
        "Permanently remove a project file after user approval.",
        buildJsonObject {
            put("type", "object")
            put("properties", buildJsonObject { put("path", buildJsonObject { put("type", "string") }) })
            put("required", buildJsonArray { add(JsonPrimitive("path")) })
            put("additionalProperties", false)
        },
    ),
)

private fun toolProp(type: String): JsonObject = buildJsonObject { put("type", type) }

private fun toolObjectSchema(properties: JsonObject, required: List<String> = emptyList()): JsonObject = buildJsonObject {
    put("type", "object")
    put("properties", properties)
    if (required.isNotEmpty()) put("required", buildJsonArray { required.forEach { add(JsonPrimitive(it)) } })
    put("additionalProperties", false)
}

private val WEB_TOOLS: List<LocalProviderTool> = listOf(
    LocalProviderTool(
        "web_search",
        "Search the public web using DuckDuckGo HTML results. Returns titles, URLs, and snippets.",
        toolObjectSchema(buildJsonObject { put("query", toolProp("string")) }, listOf("query")),
    ),
    LocalProviderTool(
        "web_fetch",
        "Fetch a public HTTP(S) page and return cleaned, truncated text. Does not execute JavaScript or reach private addresses.",
        toolObjectSchema(buildJsonObject { put("url", toolProp("string")) }, listOf("url")),
    ),
    LocalProviderTool(
        "web_scrape",
        "Fetch a public HTTP(S) page and extract structured content: title, meta description, headings, links, images, and cleaned body text. Does not execute JavaScript or reach private addresses.",
        toolObjectSchema(buildJsonObject { put("url", toolProp("string")) }, listOf("url")),
    ),
)

private val EXA_TOOLS: List<LocalProviderTool> = listOf(
    LocalProviderTool(
        "exa_search",
        "Search the web with Exa.ai (neural search). Returns ranked results with URLs, publish dates, and text highlights.",
        toolObjectSchema(
            buildJsonObject {
                put("query", toolProp("string"))
                put("numResults", toolProp("integer"))
                put("includeDomains", buildJsonObject { put("type", "array"); put("items", buildJsonObject { put("type", "string") }) })
            },
            listOf("query"),
        ),
    ),
)

private val MEDIA_READ_TOOLS: List<LocalProviderTool> = listOf(
    LocalProviderTool(
        "analyze_image",
        "Analyze an image with the configured vision model and answer a question about it, or describe it in detail. Source: a project file path or a public image URL. Provide exactly one of path/url.",
        toolObjectSchema(buildJsonObject {
            put("path", toolProp("string")); put("url", toolProp("string")); put("question", toolProp("string"))
        }),
    ),
    LocalProviderTool(
        "ocr_image",
        "Extract all readable text from an image (screenshot, photo of a document, scanned page) using the configured vision model. Source: project file path or public image URL; provide exactly one.",
        toolObjectSchema(buildJsonObject {
            put("path", toolProp("string")); put("url", toolProp("string")); put("language", toolProp("string"))
        }),
    ),
)

private val MEDIA_MUTATION_TOOLS: List<LocalProviderTool> = listOf(
    LocalProviderTool(
        "generate_image",
        "Generate an image with the configured OpenAI-compatible provider's image model and save it into the project (default assets/generated-<slug>.png). Requires approval before any API call is made.",
        toolObjectSchema(buildJsonObject {
            put("prompt", toolProp("string")); put("path", toolProp("string")); put("model", toolProp("string")); put("size", toolProp("string"))
        }, listOf("prompt")),
    ),
)

private val PDF_READ_TOOLS: List<LocalProviderTool> = listOf(
    LocalProviderTool(
        "read_pdf",
        "Extract text from a PDF: a project file saved by create_pdf (.pdf with base64: content) or a public PDF URL. Returns page-by-page text (capped). Scanned/image-only PDFs without a text layer return little or no text; use ocr_image on rendered pages for those.",
        toolObjectSchema(buildJsonObject {
            put("path", toolProp("string")); put("url", toolProp("string")); put("maxPages", toolProp("integer"))
        }),
    ),
)

private val PDF_MUTATION_TOOLS: List<LocalProviderTool> = listOf(
    LocalProviderTool(
        "create_pdf",
        "Create a real PDF file in the project from plain text content. Requires approval. To revise an existing PDF, read_pdf it first, then create_pdf a replacement at the same path. ASCII text only — non-ASCII characters are replaced.",
        toolObjectSchema(buildJsonObject {
            put("content", toolProp("string")); put("path", toolProp("string")); put("title", toolProp("string"))
        }, listOf("content")),
    ),
)

private fun cleanPath(value: JsonElement?): String {
    val path = (value as? JsonPrimitive)?.contentOrNull?.trim().orEmpty().replace('\\', '/').removePrefix("./")
    if (path.isEmpty() || path.startsWith("/") || path.split('/').contains("..") || path.contains('\u0000')) {
        throw IllegalArgumentException("Paths must stay inside the project root.")
    }
    if (path.length > 240) throw IllegalArgumentException("File path is too long.")
    return path
}

private fun lineNumbered(content: String, start: Int = 1, end: Int? = null): String {
    val lines = content.split("\n")
    val first = start.coerceAtLeast(1)
    val last = (end ?: lines.size).coerceAtMost(lines.size)
    if (first > lines.size) return "Requested start line $first, but the file has ${lines.size} lines."
    return (first..last).joinToString("\n") { index ->
        "${(index).toString().padStart(4, ' ')} │ ${lines[index - 1]}"
    }
}

private fun countOccurrences(content: String, needle: String): Int {
    if (needle.isEmpty()) return 0
    var count = 0
    var position = 0
    while (true) {
        val found = content.indexOf(needle, position)
        if (found < 0) break
        count += 1
        position = found + needle.length
    }
    return count
}

private fun makeDiff(path: String, before: String?, after: String?): String {
    if (before == after) return "No content change for $path"
    val oldLines = before?.split("\n").orEmpty()
    val newLines = after?.split("\n").orEmpty()
    val output = mutableListOf("--- a/$path", "+++ b/$path", "@@ line 1 @@")
    oldLines.take(220).forEach { output.add("-$it") }
    newLines.take(220).forEach { output.add("+$it") }
    if (oldLines.size > 220 || newLines.size > 220) output.add("… diff truncated for display …")
    return output.joinToString("\n")
}

class LocalAgentEngine(private val store: LocalStore) {
    // In-process cancellation registry, mirroring the web run-cancellation
    // store: a stop request remembers itself even if it lands before the
    // driving loop registers, and cancels any in-flight provider call.
    private val cancellationRequests: MutableSet<String> = ConcurrentHashMap.newKeySet()
    private val activeCalls: ConcurrentHashMap<String, MutableSet<Call>> = ConcurrentHashMap()

    private fun registerCall(runId: String, call: Call) {
        val calls = synchronized(activeCalls) {
            activeCalls.getOrPut(runId) { ConcurrentHashMap.newKeySet() }
        }
        calls.add(call)
        if (runId in cancellationRequests) call.cancel()
    }

    private fun unregisterCall(runId: String, call: Call) {
        activeCalls[runId]?.remove(call)
    }

    private fun clearCancellation(runId: String) {
        cancellationRequests.remove(runId)
    }

    /** Request cancellation for one run; returns true when a live call was aborted. */
    fun requestRunCancellation(runId: String): Boolean {
        cancellationRequests.add(runId)
        val calls = activeCalls[runId]
        calls?.forEach { it.cancel() }
        return !calls.isNullOrEmpty()
    }

    private fun isCancellationRequested(runId: String): Boolean = runId in cancellationRequests

    private suspend fun cancellationRequested(runId: String): Boolean =
        isCancellationRequested(runId) || store.get("run", runId)?.str("status") == "cancelled"

    private data class ConnectorToolRef(
        val connector: JsonObject,
        val tool: JsonObject,
        val providerName: String,
    )

    private fun connectorProviderName(connectorId: String, toolName: String): String =
        "mcp_${connectorId.replace("-", "").take(10)}_$toolName"
            .replace(Regex("[^a-zA-Z0-9_-]"), "_")
            .take(120)

    private suspend fun connectorToolRefs(): List<ConnectorToolRef> {
        return store.list("connector")
            .filter { it.bool("enabled", true) && it.str("status") == "connected" }
            .sortedBy { it.str("createdAt") }
            .flatMap { connector ->
                val connectorId = connector.str("id")
                (connector.arr("tools") ?: buildJsonArray { }).mapNotNull { element ->
                    val tool = element as? JsonObject ?: return@mapNotNull null
                    ConnectorToolRef(connector, tool, connectorProviderName(connectorId, tool.str("name")))
                }
            }
    }

    private suspend fun filesFor(projectId: String): List<JsonObject> =
        store.list("file").filter { it.str("projectId") == projectId }.sortedBy { it.str("path") }

    private suspend fun findFile(projectId: String, path: String): JsonObject? =
        filesFor(projectId).firstOrNull { it.str("path") == path }

    private suspend fun nextSequence(sessionId: String): Int {
        val max = store.list("message").filter { it.str("sessionId") == sessionId }.maxOfOrNull { it.int("sequence") } ?: 0
        return max + 1
    }

    private suspend fun addMessage(
        sessionId: String,
        runId: String?,
        role: String,
        content: String = "",
        toolName: String? = null,
        providerCallId: String? = null,
        toolInput: JsonObject? = null,
        toolOutput: String? = null,
        status: String = "complete",
        attachments: JsonArray? = null,
    ): JsonObject {
        val id = newId()
        val row = buildJsonObject {
            put("id", id)
            put("sessionId", sessionId)
            putNullable("runId", runId)
            put("role", role)
            put("content", content)
            putNullable("toolName", toolName)
            putNullable("providerCallId", providerCallId)
            if (toolInput != null) put("toolInput", toolInput) else put("toolInput", JsonNull)
            putNullable("toolOutput", toolOutput)
            if (attachments != null) put("attachments", attachments) else put("attachments", JsonNull)
            put("status", status)
            put("sequence", nextSequence(sessionId))
            put("createdAt", nowIso())
        }
        store.put("message", id, row)
        return row
    }

    private suspend fun updateMessage(id: String, mutator: (MutableMap<String, JsonElement>) -> Unit) {
        val current = store.get("message", id) ?: return
        val map = current.toMutableMap()
        mutator(map)
        store.put("message", id, JsonObject(map))
    }

    private suspend fun updateRun(runId: String, mutator: (MutableMap<String, JsonElement>) -> Unit): JsonObject {
        val current = store.get("run", runId) ?: throw IllegalStateException("Run not found.")
        val map = current.toMutableMap()
        mutator(map)
        val updated = JsonObject(map)
        store.put("run", runId, updated)
        return updated
    }

    private suspend fun updateSession(sessionId: String, mutator: (MutableMap<String, JsonElement>) -> Unit) {
        val current = store.get("session", sessionId) ?: return
        val map = current.toMutableMap()
        mutator(map)
        store.put("session", sessionId, JsonObject(map))
    }

    suspend fun createSession(projectId: String, providerId: String?): JsonObject {
        val provider = providerId?.let { store.get("provider", it) }
        val id = newId()
        val timestamp = nowIso()
        val row = buildJsonObject {
            put("id", id)
            put("projectId", projectId)
            put("providerId", provider?.let { JsonPrimitive(it.str("id")) } ?: JsonNull)
            put("title", "New session")
            put("model", provider?.str("model").orEmpty())
            put("systemPrompt", DEFAULT_LOCAL_SYSTEM_PROMPT)
            put("maxSteps", 8)
            put("status", "idle")
            put("createdAt", timestamp)
            put("updatedAt", timestamp)
        }
        store.put("session", id, row)
        return row
    }

    private fun stateOf(run: JsonObject): MutableMap<String, JsonElement> {
        val state = run.obj("state")?.toMutableMap() ?: mutableMapOf()
        if (state["messages"] !is JsonArray) state["messages"] = buildJsonArray { }
        if (state["pendingResults"] !is JsonArray) state["pendingResults"] = buildJsonArray { }
        return state
    }

    private fun appendToolResults(protocol: String, messages: JsonArray, results: JsonArray): JsonArray {
        val output = messages.toMutableList()
        if (protocol == "anthropic") {
            output.add(buildJsonObject {
                put("role", "user")
                put("content", buildJsonArray {
                    results.forEach { item ->
                        val result = item as? JsonObject ?: return@forEach
                        add(buildJsonObject {
                            put("type", "tool_result")
                            put("tool_use_id", result.str("callId"))
                            put("content", result.str("content"))
                            put("is_error", result.bool("isError"))
                        })
                    }
                })
            })
        } else {
            results.forEach { item ->
                val result = item as? JsonObject ?: return@forEach
                output.add(buildJsonObject {
                    put("role", "tool")
                    put("tool_call_id", result.str("callId"))
                    put("content", result.str("content"))
                })
            }
        }
        return JsonArray(output)
    }

    private suspend fun failRun(runId: String, sessionId: String, error: String) {
        val run = store.get("run", runId)
        updateRun(runId) { map ->
            map["status"] = JsonPrimitive("failed")
            map["error"] = JsonPrimitive(error.take(1600))
            map["completedAt"] = JsonPrimitive(nowIso())
            map["durationMs"] = JsonPrimitive(run?.int("durationMs") ?: 0)
        }
        updateSession(sessionId) { map ->
            map["status"] = JsonPrimitive("idle")
            map["updatedAt"] = JsonPrimitive(nowIso())
        }
    }

    private suspend fun cancelRun(runId: String, sessionId: String, state: MutableMap<String, JsonElement>? = null): JsonObject {
        val run = store.get("run", runId)
        updateRun(runId) { map ->
            map["status"] = JsonPrimitive("cancelled")
            map["error"] = JsonPrimitive("Stopped by user.")
            map["completedAt"] = JsonPrimitive(nowIso())
            map["durationMs"] = JsonPrimitive(run?.int("durationMs") ?: 0)
            if (state != null) map["state"] = JsonObject(state)
        }
        updateSession(sessionId) { map ->
            map["status"] = JsonPrimitive("idle")
            map["updatedAt"] = JsonPrimitive(nowIso())
        }
        return store.get("run", runId)!!
    }

    /**
     * Stop every active run in a session: remember the cancellation, abort any
     * in-flight provider call, reject pending approvals, and persist the
     * cancelled state. The driving loop observes the same request and exits
     * through its cancellation path instead of overwriting the run.
     */
    suspend fun stopSessionRuns(sessionId: String): List<JsonObject> {
        val active = store.list("run").filter {
            it.str("sessionId") == sessionId && (it.str("status") == "running" || it.str("status") == "awaiting_approval")
        }
        val stopped = mutableListOf<JsonObject>()
        for (run in active) {
            val runId = run.str("id")
            requestRunCancellation(runId)
            store.list("toolAction")
                .filter { it.str("runId") == runId && it.str("status") == "pending" }
                .forEach { action ->
                    val note = "Cancelled by user before this action ran."
                    val actionMap = action.toMutableMap().apply {
                        put("status", JsonPrimitive("rejected"))
                        put("result", JsonPrimitive(note))
                        put("resolvedAt", JsonPrimitive(nowIso()))
                    }
                    store.put("toolAction", action.str("id"), JsonObject(actionMap))
                    action.strOrNull("messageId")?.let { messageId ->
                        updateMessage(messageId) { map ->
                            map["status"] = JsonPrimitive("rejected")
                            map["toolOutput"] = JsonPrimitive(note)
                        }
                    }
                }
            stopped.add(cancelRun(runId, sessionId))
        }
        if (active.isNotEmpty()) {
            updateSession(sessionId) { map ->
                map["status"] = JsonPrimitive("idle")
                map["updatedAt"] = JsonPrimitive(nowIso())
            }
        }
        return stopped
    }

    suspend fun startRun(sessionId: String, prompt: String, attachments: JsonArray? = null, mode: String = "fast"): JsonObject {
        BackupRuntime.assertNotMaintaining()
        val cleanPrompt = prompt.trim()
        if (cleanPrompt.isEmpty()) throw IllegalArgumentException("Enter a task before starting a run.")
        if (cleanPrompt.length > 20_000) throw IllegalArgumentException("Keep a single task under 20,000 characters.")
        val session = store.get("session", sessionId) ?: throw IllegalArgumentException("Session not found.")
        val providerId = session.strOrNull("providerId") ?: throw IllegalArgumentException("Connect a provider before starting a run.")
        val provider = store.get("provider", providerId) ?: throw IllegalArgumentException("The selected provider no longer exists.")
        val active = store.list("run").firstOrNull {
            it.str("sessionId") == sessionId && (it.str("status") == "running" || it.str("status") == "awaiting_approval")
        }
        if (active != null) throw IllegalArgumentException("This session already has a ${active.str("status").replace('_', ' ')} run.")

        val preferences = store.preferences()
        val previous = store.list("run")
            .filter { it.str("sessionId") == sessionId && it.str("status") == "completed" && it.str("providerId") == providerId }
            .maxByOrNull { it.str("startedAt") }
        val previousMessages = if (previous != null && preferences.bool("shareContextHistory", true)) {
            (previous.obj("state")?.arr("messages") ?: buildJsonArray { }).toList()
        } else emptyList()
        val safeAttachments = (attachments ?: buildJsonArray { })
            .mapNotNull { it as? JsonObject }
            .filter { it.str("mime").startsWith("image/") && it.str("data").length < 2_800_000 }
            .take(3)
        val userContent: JsonElement = if (safeAttachments.isEmpty()) {
            JsonPrimitive(cleanPrompt)
        } else if (provider.str("protocol") == "anthropic") {
            buildJsonArray {
                add(buildJsonObject { put("type", "text"); put("text", cleanPrompt) })
                safeAttachments.forEach { attachment ->
                    add(buildJsonObject {
                        put("type", "image")
                        put("source", buildJsonObject {
                            put("type", "base64")
                            put("media_type", attachment.str("mime"))
                            put("data", attachment.str("data"))
                        })
                    })
                }
            }
        } else {
            buildJsonArray {
                add(buildJsonObject { put("type", "text"); put("text", cleanPrompt) })
                safeAttachments.forEach { attachment ->
                    add(buildJsonObject {
                        put("type", "image_url")
                        put("image_url", buildJsonObject {
                            put("url", "data:${attachment.str("mime")};base64,${attachment.str("data")}")
                        })
                    })
                }
            }
        }
        val conversation = buildJsonArray {
            previousMessages.forEach { add(it) }
            add(buildJsonObject { put("role", "user"); put("content", userContent) })
        }
        addMessage(sessionId, null, "user", cleanPrompt, attachments = JsonArray(safeAttachments))
        val runId = newId()
        val startedAt = nowIso()
        val run = buildJsonObject {
            put("id", runId)
            put("sessionId", sessionId)
            put("providerId", providerId)
            put("status", "running")
            put("model", provider.str("model"))
            put("steps", 0)
            put("inputTokens", 0)
            put("outputTokens", 0)
            put("durationMs", 0)
            put("error", JsonNull)
            put("state", buildJsonObject {
                put("messages", conversation)
                put("pendingResults", buildJsonArray { })
                put("mode", when (mode) { "reasoning" -> "reasoning"; "direct" -> "direct"; else -> "fast" })
            })
            put("startedAt", startedAt)
            put("completedAt", JsonNull)
        }
        store.put("run", runId, run)
        updateSession(sessionId) { map ->
            map["status"] = JsonPrimitive("running")
            if (session.str("title") == "New session") map["title"] = JsonPrimitive(cleanPrompt.replace(Regex("\\s+"), " ").take(64))
            map["model"] = JsonPrimitive(provider.str("model"))
            map["updatedAt"] = JsonPrimitive(nowIso())
        }
        return driveRun(runId)
    }

    suspend fun driveRun(runId: String): JsonObject {
        return try {
            driveRunLoop(runId)
        } finally {
            clearCancellation(runId)
            activeCalls.remove(runId)
        }
    }

    private suspend fun driveRunLoop(runId: String): JsonObject {
        var run = store.get("run", runId) ?: throw IllegalArgumentException("Run not found.")
        val session = store.get("session", run.str("sessionId")) ?: throw IllegalArgumentException("Session not found.")
        val provider = store.get("provider", run.str("providerId")) ?: run {
            failRun(runId, run.str("sessionId"), "The session or provider no longer exists.")
            return store.get("run", runId)!!
        }
        val connection = store.connection(provider)
        val preferences = store.preferences()
        val state = stateOf(run)
        val mode = state["mode"]?.let { (it as? JsonPrimitive)?.contentOrNull } ?: "fast"
        val directChat = mode == "direct"
        val fileTools = if (preferences.bool("fileTools", true)) BASE_TOOLS else BASE_TOOLS.filter { it.name !in MUTATING_TOOLS }
        val connectorRefs = if (!directChat && preferences.bool("networkEgress", false) && preferences.bool("connectorDiscovery", true)) {
            connectorToolRefs()
        } else {
            emptyList()
        }
        val connectorTools = connectorRefs.map { ref ->
            val tool = ref.tool
            LocalProviderTool(
                ref.providerName,
                "[Remote MCP; ${if (tool.bool("readOnly")) "read-only" else "approval required"}] ${tool.str("description", "Remote tool discovered through MCP")}",
                tool.obj("inputSchema") ?: buildJsonObject { put("type", "object"); put("properties", buildJsonObject { }) },
            )
        }
        val toolAccess = preferences.str("toolAccess", "auto")
        val webToolList = if (!directChat && preferences.bool("networkEgress", false) && preferences.bool("webSearch", false) && toolAccess != "on_demand") WEB_TOOLS else emptyList()
        val exaApiKey = preferences.str("exaApiKey")
        val exaToolList = if (!directChat && preferences.bool("networkEgress", false) && preferences.bool("exaSearch", false) && toolAccess != "on_demand" && exaApiKey.isNotBlank()) EXA_TOOLS else emptyList()
        val mediaToolList = if (directChat) emptyList() else buildList {
            if (preferences.bool("imageTools", false)) {
                addAll(MEDIA_READ_TOOLS)
                if (connection.protocol == "openai") addAll(MEDIA_MUTATION_TOOLS)
            }
            if (preferences.bool("pdfTools", true)) {
                addAll(PDF_READ_TOOLS)
                addAll(PDF_MUTATION_TOOLS)
            }
        }
        val tools = if (directChat) emptyList() else fileTools + webToolList + exaToolList + mediaToolList + connectorTools
        val pendingRecovery = state["pendingResults"] as? JsonArray
        if (pendingRecovery != null && pendingRecovery.isNotEmpty()) {
            state["messages"] = appendToolResults(connection.protocol, state["messages"] as JsonArray, pendingRecovery)
            state["pendingResults"] = buildJsonArray { }
        }
        var steps = run.int("steps")
        var inputTokens = run.int("inputTokens")
        var outputTokens = run.int("outputTokens")
        val maxSteps = session.int("maxSteps", 8)
        val startedAtMs = System.currentTimeMillis()

        suspend fun stopIfCancelled(): JsonObject? {
            if (!cancellationRequested(runId)) return null
            updateRun(runId) { map ->
                map["steps"] = JsonPrimitive(steps)
                map["inputTokens"] = JsonPrimitive(inputTokens)
                map["outputTokens"] = JsonPrimitive(outputTokens)
                map["state"] = JsonObject(state)
            }
            return cancelRun(runId, session.str("id"), state)
        }

        while (steps < maxSteps) {
            stopIfCancelled()?.let { return it }
            val reply = try {
                LocalProviderClient.callProvider(
                    connection = connection,
                    system = session.str("systemPrompt").ifBlank { DEFAULT_LOCAL_SYSTEM_PROMPT } +
                        if (directChat) "\n\nDirect chat mode: this is a plain conversation with no tools available. Answer directly and concisely; do not claim to have inspected files or the web." else "",
                    messages = (state["messages"] as? JsonArray) ?: buildJsonArray { },
                    tools = tools,
                    maxTokens = if (mode == "reasoning") {
                        minOf(64_000, maxOf(connection.maxTokens * 2, 8192))
                    } else {
                        connection.maxTokens
                    },
                    mode = if (directChat) null else mode,
                    isCancelled = { isCancellationRequested(runId) },
                    registerCall = { call -> registerCall(runId, call) },
                    unregisterCall = { call -> unregisterCall(runId, call) },
                )
            } catch (error: Exception) {
                stopIfCancelled()?.let { return it }
                if (error is ProviderCancelledException || isCancellationRequested(runId)) {
                    return cancelRun(runId, session.str("id"), state)
                }
                return failRunAndReturn(runId, session.str("id"), error.message ?: "Provider request failed")
            }
            steps += 1
            inputTokens += reply.inputTokens
            outputTokens += reply.outputTokens
            val messages = ((state["messages"] as? JsonArray) ?: buildJsonArray { }).toMutableList()
            messages.add(reply.rawMessage)
            state["messages"] = JsonArray(messages)
            state["pendingResults"] = buildJsonArray { }
            if (reply.text.isNotBlank()) {
                addMessage(session.str("id"), runId, "assistant", reply.text)
            }
            run = updateRun(runId) { map ->
                map["steps"] = JsonPrimitive(steps)
                map["inputTokens"] = JsonPrimitive(inputTokens)
                map["outputTokens"] = JsonPrimitive(outputTokens)
                map["state"] = JsonObject(state)
            }

            if (reply.calls.isEmpty()) {
                stopIfCancelled()?.let { return it }
                val duration = (System.currentTimeMillis() - startedAtMs).toInt() + run.int("durationMs")
                updateRun(runId) { map ->
                    map["status"] = JsonPrimitive("completed")
                    map["durationMs"] = JsonPrimitive(duration)
                    map["completedAt"] = JsonPrimitive(nowIso())
                    map["state"] = JsonObject(state)
                }
                updateSession(session.str("id")) { map ->
                    map["status"] = JsonPrimitive("idle")
                    map["updatedAt"] = JsonPrimitive(nowIso())
                }
                return store.get("run", runId)!!
            }

            val turnResults = mutableListOf<JsonElement>()
            var pendingCount = 0
            for ((callIndex, call) in reply.calls.withIndex()) {
                if (callIndex > 0 && isCancellationRequested(runId)) {
                    reply.calls.drop(callIndex).forEach { remaining ->
                        turnResults.add(buildJsonObject {
                            put("callId", remaining.id)
                            put("content", "Cancelled by user before this tool ran.")
                            put("isError", true)
                        })
                    }
                    break
                }
                val toolMessage = addMessage(
                    session.str("id"), runId, "tool", toolName = call.name, providerCallId = call.id,
                    toolInput = call.input, status = "running",
                )
                val remoteRef = connectorRefs.firstOrNull { it.providerName == call.name }
                val remoteNeedsApproval = remoteRef != null && !remoteRef.tool.bool("readOnly")
                if ((call.name in MUTATING_TOOLS && (call.name in MEDIA_MUTATING_TOOL_NAMES || preferences.bool("fileTools", true))) || remoteNeedsApproval) {
                    try {
                        val preview = if (remoteNeedsApproval) {
                            buildJsonObject {
                                put("path", JsonNull)
                                put("diff", "Remote MCP mutation: ${call.name}\n${call.input}")
                            }
                        } else {
                            previewMutation(session.str("projectId"), call.name, call.input)
                        }
                        val actionId = newId()
                        store.put("toolAction", actionId, buildJsonObject {
                            put("id", actionId)
                            put("runId", runId)
                            put("sessionId", session.str("id"))
                            put("messageId", toolMessage.str("id"))
                            put("providerCallId", call.id)
                            put("toolName", call.name)
                            put("input", call.input)
                            if (preview.strOrNull("path") != null) put("path", preview.str("path")) else put("path", JsonNull)
                            put("diff", preview.str("diff"))
                            put("status", "pending")
                            put("result", JsonNull)
                            put("createdAt", nowIso())
                            put("resolvedAt", JsonNull)
                        })
                        updateMessage(toolMessage.str("id")) { map ->
                            map["status"] = JsonPrimitive("awaiting_approval")
                            map["toolOutput"] = JsonPrimitive("Waiting for a human decision.")
                        }
                        pendingCount += 1
                    } catch (error: Exception) {
                        val message = error.message ?: "Invalid mutation"
                        updateMessage(toolMessage.str("id")) { map ->
                            map["status"] = JsonPrimitive("failed")
                            map["toolOutput"] = JsonPrimitive(message)
                        }
                        turnResults.add(buildJsonObject {
                            put("callId", call.id); put("content", message); put("isError", true)
                        })
                    }
                    continue
                }
                try {
                    val result = if (remoteRef != null) {
                        LocalConnectors.executeTool(
                            endpoint = remoteRef.connector.str("url"),
                            token = SecretBox.decrypt(remoteRef.connector.strOrNull("tokenEncrypted")),
                            toolName = remoteRef.tool.str("name"),
                            input = call.input,
                        )
                    } else if (call.name in MEDIA_READ_TOOL_NAMES) {
                        executeMediaReadTool(session.str("projectId"), call.name, call.input, connection)
                    } else if (call.name == "exa_search") {
                        executeExaSearch(call.input, exaApiKey)
                    } else if (call.name.startsWith("web_")) {
                        executeWebTool(call.name, call.input)
                    } else {
                        executeReadTool(session.str("projectId"), call.name, call.input)
                    }
                    updateMessage(toolMessage.str("id")) { map ->
                        map["status"] = JsonPrimitive("complete")
                        map["toolOutput"] = JsonPrimitive(result)
                    }
                    turnResults.add(buildJsonObject { put("callId", call.id); put("content", result) })
                } catch (error: Exception) {
                    val message = error.message ?: "Tool failed"
                    updateMessage(toolMessage.str("id")) { map ->
                        map["status"] = JsonPrimitive("failed")
                        map["toolOutput"] = JsonPrimitive(message)
                    }
                    turnResults.add(buildJsonObject { put("callId", call.id); put("content", message); put("isError", true) })
                }
            }

            if (pendingCount > 0) {
                state["pendingResults"] = JsonArray(turnResults)
                stopIfCancelled()?.let { return it }
                updateRun(runId) { map ->
                    map["status"] = JsonPrimitive("awaiting_approval")
                    map["state"] = JsonObject(state)
                    map["steps"] = JsonPrimitive(steps)
                    map["inputTokens"] = JsonPrimitive(inputTokens)
                    map["outputTokens"] = JsonPrimitive(outputTokens)
                }
                updateSession(session.str("id")) { map ->
                    map["status"] = JsonPrimitive("awaiting_approval")
                    map["updatedAt"] = JsonPrimitive(nowIso())
                }
                return store.get("run", runId)!!
            }

            state["messages"] = appendToolResults(connection.protocol, state["messages"] as JsonArray, JsonArray(turnResults))
            updateRun(runId) { map ->
                map["state"] = JsonObject(state)
                map["steps"] = JsonPrimitive(steps)
                map["inputTokens"] = JsonPrimitive(inputTokens)
                map["outputTokens"] = JsonPrimitive(outputTokens)
            }
        }

        stopIfCancelled()?.let { return it }
        return failRunAndReturn(runId, session.str("id"), "Step budget exhausted after $maxSteps model calls. Increase the session limit or start a focused follow-up.")
    }

    private suspend fun failRunAndReturn(runId: String, sessionId: String, message: String): JsonObject {
        failRun(runId, sessionId, message)
        return store.get("run", runId)!!
    }

    suspend fun resolveActions(runId: String, decisions: JsonObject, sessionId: String? = null): JsonObject {
        BackupRuntime.assertNotMaintaining()
        val run = store.get("run", runId) ?: throw IllegalArgumentException("Run not found.")
        if (run.str("status") != "awaiting_approval") throw IllegalArgumentException("This run is not waiting for approval.")
        if (sessionId != null && run.str("sessionId") != sessionId) {
            throw IllegalArgumentException("That run does not belong to this session.")
        }
        val session = store.get("session", run.str("sessionId")) ?: throw IllegalArgumentException("Session not found.")
        val provider = store.get("provider", run.str("providerId")) ?: throw IllegalArgumentException("Provider not found.")
        val protocol = provider.str("protocol", "openai")
        val pending = store.list("toolAction")
            .filter { it.str("runId") == runId && it.str("status") == "pending" }
            .sortedBy { it.str("createdAt") }
        if (pending.isEmpty()) throw IllegalArgumentException("No pending mutations were found.")
        for (action in pending) {
            if (decisions.strOrNull(action.str("id")) == null) {
                throw IllegalArgumentException("Approve or reject every pending mutation before continuing.")
            }
        }
        val state = stateOf(run)
        val results = ((state["pendingResults"] as? JsonArray) ?: buildJsonArray { }).toMutableList()
        for ((actionIndex, action) in pending.withIndex()) {
            if (isCancellationRequested(runId)) {
                for (rest in pending.drop(actionIndex)) {
                    val note = "Cancelled by user before this action ran."
                    val restMap = rest.toMutableMap().apply {
                        put("status", JsonPrimitive("rejected"))
                        put("result", JsonPrimitive(note))
                        put("resolvedAt", JsonPrimitive(nowIso()))
                    }
                    store.put("toolAction", rest.str("id"), JsonObject(restMap))
                    rest.strOrNull("messageId")?.let { messageId ->
                        updateMessage(messageId) { map ->
                            map["status"] = JsonPrimitive("rejected")
                            map["toolOutput"] = JsonPrimitive(note)
                        }
                    }
                    results.add(buildJsonObject {
                        put("callId", rest.str("providerCallId"))
                        put("content", note)
                        put("isError", true)
                    })
                }
                state["messages"] = appendToolResults(protocol, state["messages"] as JsonArray, JsonArray(results))
                state["pendingResults"] = buildJsonArray { }
                updateRun(runId) { map -> map["state"] = JsonObject(state) }
                return cancelRun(runId, session.str("id"), state)
            }
            val decision = decisions.str(action.str("id"))
            var output = "The user rejected this mutation. No files were changed."
            var status = "rejected"
            var isError = true
            if (decision == "approved") {
                try {
                    val toolName = action.str("toolName")
                    val input = action.obj("input") ?: buildJsonObject { }
                    output = if (toolName.startsWith("mcp_")) {
                        val ref = connectorToolRefs().firstOrNull { it.providerName == toolName }
                            ?: throw IllegalStateException("The remote connector or tool is no longer enabled. Rediscover it and retry.")
                        LocalConnectors.executeTool(
                            endpoint = ref.connector.str("url"),
                            token = SecretBox.decrypt(ref.connector.strOrNull("tokenEncrypted")),
                            toolName = ref.tool.str("name"),
                            input = input,
                        )
                    } else if (toolName in MEDIA_MUTATING_TOOL_NAMES) {
                        commitMediaMutation(session.str("projectId"), toolName, input, store.connection(provider))
                    } else {
                        commitMutation(session.str("projectId"), toolName, input)
                    }
                    status = "applied"
                    isError = false
                } catch (error: Exception) {
                    output = error.message ?: "Mutation failed"
                    status = "failed"
                }
            }
            val actionMap = action.toMutableMap().apply {
                put("status", JsonPrimitive(status))
                put("result", JsonPrimitive(output))
                put("resolvedAt", JsonPrimitive(nowIso()))
            }
            store.put("toolAction", action.str("id"), JsonObject(actionMap))
            action.strOrNull("messageId")?.let { messageId ->
                updateMessage(messageId) { map ->
                    map["status"] = JsonPrimitive(if (status == "applied") "complete" else status)
                    map["toolOutput"] = JsonPrimitive(output)
                }
            }
            results.add(buildJsonObject {
                put("callId", action.str("providerCallId"))
                put("content", output)
                put("isError", isError)
            })
        }
        state["pendingResults"] = buildJsonArray { }
        state["messages"] = appendToolResults(protocol, state["messages"] as JsonArray, JsonArray(results))
        if (isCancellationRequested(runId)) {
            return cancelRun(runId, session.str("id"), state)
        }
        updateRun(runId) { map ->
            map["status"] = JsonPrimitive("running")
            map["error"] = JsonNull
            map["state"] = JsonObject(state)
        }
        updateSession(session.str("id")) { map ->
            map["status"] = JsonPrimitive("running")
            map["updatedAt"] = JsonPrimitive(nowIso())
        }
        return driveRun(runId)
    }

    suspend fun retryRun(runId: String, sessionId: String): JsonObject {
        BackupRuntime.assertNotMaintaining()
        val session = store.get("session", sessionId) ?: throw IllegalArgumentException("Session not found.")
        val run = store.get("run", runId) ?: throw IllegalArgumentException("Run not found.")
        if (run.str("sessionId") != sessionId) throw IllegalArgumentException("That run does not belong to this session.")
        if (run.str("status") == "running") throw IllegalArgumentException("That run is still running.")
        if (run.str("status") == "completed") throw IllegalArgumentException("Completed runs do not need a retry. Start a follow-up instead.")
        if (run.str("status") == "awaiting_approval") throw IllegalArgumentException("Resolve the pending approvals before retrying.")
        val provider = store.get("provider", session.strOrNull("providerId") ?: "")
            ?: throw IllegalArgumentException("Connect a provider before retrying.")
        if (run.str("providerId") != provider.str("id")) {
            throw IllegalArgumentException("The active provider changed since this run. Start a follow-up with the new provider.")
        }
        clearCancellation(runId)
        activeCalls.remove(runId)
        val state = stateOf(run)
        updateRun(runId) { map ->
            map["status"] = JsonPrimitive("running")
            map["error"] = JsonNull
            map["steps"] = JsonPrimitive(0)
            map["completedAt"] = JsonNull
            map["durationMs"] = JsonPrimitive(0)
            map["providerId"] = JsonPrimitive(provider.str("id"))
            map["model"] = JsonPrimitive(provider.str("model"))
            map["state"] = JsonObject(state)
        }
        updateSession(sessionId) { map ->
            map["status"] = JsonPrimitive("running")
            map["providerId"] = JsonPrimitive(provider.str("id"))
            map["model"] = JsonPrimitive(provider.str("model"))
            map["updatedAt"] = JsonPrimitive(nowIso())
        }
        return driveRun(runId)
    }

    suspend fun runChecks(projectId: String, paths: JsonArray?): String =
        executeReadTool(projectId, "run_checks", buildJsonObject { if (paths != null) put("paths", paths) })

    private suspend fun executeReadTool(projectId: String, name: String, input: JsonObject): String {
        if (name == "list_files") {
            val prefix = input.str("prefix")
            val files = filesFor(projectId).filter { it.str("path").startsWith(prefix) }
            if (files.isEmpty()) return "No files found${if (prefix.isNotEmpty()) " under $prefix" else ""}."
            return files.joinToString("\n") { file ->
                val content = file.str("content")
                "${file.str("path")}  (${content.length} chars, ${content.split("\n").size} lines)"
            }
        }
        if (name == "read_file") {
            val path = cleanPath(input["path"])
            val file = findFile(projectId, path) ?: throw IllegalArgumentException("File not found: $path")
            val stored = file.str("content")
            if (stored.startsWith("base64:")) {
                val kind = if (path.lowercase().endsWith(".pdf")) "read_pdf" else "analyze_image/ocr_image"
                return "$path is a binary file (${stored.length} encoded chars). Use $kind to inspect it instead of reading raw bytes."
            }
            val start = input.int("startLine", 1)
            val end = (input["endLine"] as? JsonPrimitive)?.intOrNull
            return "$path\n${lineNumbered(file.str("content"), start, end)}"
        }
        if (name == "search_files") {
            val query = input.str("query")
            if (query.isEmpty()) throw IllegalArgumentException("search_files requires a query.")
            val sensitive = input.bool("caseSensitive")
            val needle = if (sensitive) query else query.lowercase()
            val prefix = input.str("prefix")
            val results = mutableListOf<String>()
            for (file in filesFor(projectId)) {
                if (!file.str("path").startsWith(prefix)) continue
                file.str("content").split("\n").forEachIndexed { index, line ->
                    val haystack = if (sensitive) line else line.lowercase()
                    if (haystack.contains(needle) && results.size < 100) {
                        results.add("${file.str("path")}:${index + 1}: ${line.trim().take(240)}")
                    }
                }
            }
            return results.joinToString("\n").ifEmpty { "No literal matches for \"$query\"." }
        }
        if (name == "symbol_outline") {
            val exact = input.strOrNull("path")?.let { cleanPath(JsonPrimitive(it)) }
            val matcher = Regex("^\\s*(?:export\\s+)?(?:default\\s+)?(?:async\\s+)?(class|interface|type|enum|function|const)\\s+([A-Za-z_$][\\w$]*)|^\\s*(?:public|private|internal)?\\s*(?:suspend\\s+)?fun\\s+([A-Za-z_$][\\w$]*)")
            val outlines = mutableListOf<String>()
            for (file in filesFor(projectId)) {
                if (exact != null && file.str("path") != exact) continue
                val symbols = mutableListOf<String>()
                file.str("content").split("\n").forEachIndexed { index, line ->
                    val match = matcher.find(line) ?: return@forEachIndexed
                    val symbol = match.groupValues[2].ifEmpty { match.groupValues[3] }
                    if (symbol.isNotEmpty()) symbols.add("  ${index + 1}: ${match.groupValues[1].ifEmpty { "fun" }} $symbol")
                }
                if (symbols.isNotEmpty()) outlines.add("${file.str("path")}\n${symbols.joinToString("\n")}")
            }
            return outlines.joinToString("\n").ifEmpty { "No supported symbols found." }
        }
        if (name == "run_checks") {
            val requested = input.arr("paths")?.map { cleanPath(it) }
            val files = filesFor(projectId).filter { requested == null || requested.contains(it.str("path")) }
            val reports = mutableListOf<String>()
            var issueCount = 0
            for (file in files) {
                val issues = mutableListOf<String>()
                val content = file.str("content")
                content.split("\n").forEachIndexed { index, line ->
                    if (Regex("^(<{7}|={7}|>{7})").containsMatchIn(line)) issues.add("L${index + 1}: merge conflict marker")
                    if (Regex("[ \\t]+$").containsMatchIn(line)) issues.add("L${index + 1}: trailing whitespace")
                    if (line.length > 180) issues.add("L${index + 1}: long line (${line.length} chars)")
                }
                if (content.isNotEmpty() && !content.endsWith("\n")) issues.add("missing final newline")
                if (file.str("path").endsWith(".json")) {
                    try { localJson.parseToJsonElement(content) } catch (error: Exception) { issues.add("invalid JSON: ${error.message}") }
                }
                if (issues.isNotEmpty()) {
                    issueCount += issues.size
                    reports.add("${file.str("path")}\n${issues.take(40).joinToString("\n") { "  • $it" }}")
                }
            }
            if (requested != null) {
                val missing = requested.filter { path -> files.none { it.str("path") == path } }
                missing.forEach { reports.add("$it\n  • file not found") }
                issueCount += missing.size
            }
            return "${files.size} files checked; $issueCount issue${if (issueCount == 1) "" else "s"}.\n${reports.joinToString("\n").ifEmpty { "All deterministic checks passed." }}"
        }
        throw IllegalArgumentException("Unknown or mutating tool: $name")
    }

    private suspend fun previewMutation(projectId: String, name: String, input: JsonObject): JsonObject {
        if (name in MEDIA_MUTATING_TOOL_NAMES) return previewMediaMutation(projectId, name, input)
        val path = cleanPath(input["path"])
        val file = findFile(projectId, path)
        var after: String? = null
        when (name) {
            "write_file" -> {
                val content = input.strOrNull("content") ?: throw IllegalArgumentException("write_file requires string content.")
                if (input.bool("createOnly") && file != null) throw IllegalArgumentException("File already exists: $path")
                after = content
            }
            "patch_file" -> {
                if (file == null) throw IllegalArgumentException("Cannot patch missing file: $path")
                val oldText = input.str("oldText")
                val newText = input.strOrNull("newText") ?: throw IllegalArgumentException("patch_file requires string newText.")
                if (oldText.isEmpty()) throw IllegalArgumentException("patch_file requires non-empty oldText.")
                val occurrences = countOccurrences(file.str("content"), oldText)
                if (occurrences == 0) throw IllegalArgumentException("oldText was not found in $path. Read the file and retry.")
                if (occurrences > 1 && !input.bool("replaceAll")) throw IllegalArgumentException("oldText occurs $occurrences times. Add context or set replaceAll explicitly.")
                after = if (input.bool("replaceAll")) file.str("content").replace(oldText, newText) else file.str("content").replaceFirst(oldText, newText)
            }
            "delete_file" -> {
                if (file == null) throw IllegalArgumentException("Cannot delete missing file: $path")
            }
            else -> throw IllegalArgumentException("Unsupported mutation: $name")
        }
        return buildJsonObject {
            put("path", path)
            put("diff", makeDiff(path, file?.str("content"), after))
        }
    }

    private suspend fun commitMutation(projectId: String, name: String, input: JsonObject): String {
        val preview = previewMutation(projectId, name, input)
        val path = preview.str("path")
        val file = findFile(projectId, path)
        if (name == "delete_file") {
            if (file != null) store.delete("file", file.str("id"))
            return "Deleted $path."
        }
        val content = when (name) {
            "write_file" -> input.str("content")
            "patch_file" -> {
                val current = file?.str("content") ?: ""
                val oldText = input.str("oldText")
                val newText = input.str("newText")
                if (input.bool("replaceAll")) current.replace(oldText, newText) else current.replaceFirst(oldText, newText)
            }
            else -> throw IllegalArgumentException("Unsupported mutation: $name")
        }
        if (file == null) {
            val id = newId()
            val timestamp = nowIso()
            store.put("file", id, buildJsonObject {
                put("id", id); put("projectId", projectId); put("path", path); put("content", content)
                put("createdAt", timestamp); put("updatedAt", timestamp)
            })
            return "Created $path (${content.length} chars)."
        }
        val map = file.toMutableMap().apply {
            put("content", JsonPrimitive(content))
            put("updatedAt", JsonPrimitive(nowIso()))
        }
        store.put("file", file.str("id"), JsonObject(map))
        return "Updated $path (${content.length} chars)."
    }

    // ------------------------------------------------------------------
    // Web, Exa, image, and PDF tools (parity with the web media-tools).
    // ------------------------------------------------------------------

    private val localHttpClient: OkHttpClient = OkHttpClient.Builder()
        .connectTimeout(15, TimeUnit.SECONDS)
        .readTimeout(30, TimeUnit.SECONDS)
        .writeTimeout(30, TimeUnit.SECONDS)
        .build()

    private val localImageHttpClient: OkHttpClient = OkHttpClient.Builder()
        .connectTimeout(15, TimeUnit.SECONDS)
        .readTimeout(120, TimeUnit.SECONDS)
        .writeTimeout(30, TimeUnit.SECONDS)
        .build()

    private val localJsonMediaType = "application/json; charset=utf-8".toMediaType()

    private fun jsonIntOrNull(input: JsonObject, key: String): Int? =
        (input[key] as? JsonPrimitive)?.contentOrNull?.toDoubleOrNull()?.toInt()

    private fun slugifyMedia(value: String): String =
        value.lowercase().replace(Regex("[^a-z0-9]+"), "-").replace(Regex("^-+|-+$"), "").take(40).ifEmpty { "document" }

    private fun defaultMediaPath(name: String, input: JsonObject): String {
        val explicit = input.strOrNull("path")?.takeIf { it.isNotBlank() }
        if (explicit != null) return cleanPath(JsonPrimitive(explicit))
        if (name == "generate_image") {
            val prompt = input.strOrNull("prompt") ?: "image"
            return "assets/generated-${slugifyMedia(prompt)}.png"
        }
        val title = input.strOrNull("title")?.takeIf { it.isNotBlank() } ?: "document"
        return "docs/${slugifyMedia(title)}.pdf"
    }

    private fun mimeForMediaPath(path: String): String {
        val ext = path.substringAfterLast('.', "").lowercase()
        return when (ext) {
            "png" -> "image/png"
            "jpg", "jpeg" -> "image/jpeg"
            "webp" -> "image/webp"
            "gif" -> "image/gif"
            else -> "image/png"
        }
    }

    private fun sniffImageMime(bytes: ByteArray): String? {
        if (bytes.size >= 8 && bytes[0] == 0x89.toByte() && bytes[1] == 0x50.toByte() && bytes[2] == 0x4E.toByte() && bytes[3] == 0x47.toByte()) return "image/png"
        if (bytes.size >= 3 && bytes[0] == 0xFF.toByte() && bytes[1] == 0xD8.toByte() && bytes[2] == 0xFF.toByte()) return "image/jpeg"
        if (bytes.size >= 12 && bytes.decodeToString(0, 4, Charsets.ISO_8859_1) == "RIFF" && bytes.decodeToString(8, 12, Charsets.ISO_8859_1) == "WEBP") return "image/webp"
        if (bytes.size >= 6 && bytes.decodeToString(0, 6, Charsets.ISO_8859_1).startsWith("GIF")) return "image/gif"
        return null
    }

    private fun decodeStoredBinary(content: String, path: String): ByteArray {
        var data = content.trim()
        val dataUrl = Regex("^data:([^;,]+)(?:;[^,]*)?;base64,([\\s\\S]*)$").find(data)
        if (dataUrl != null) {
            data = dataUrl.groupValues[2]
        } else if (data.startsWith("base64:")) {
            data = data.substring("base64:".length)
        }
        data = data.replace(Regex("\\s+"), "")
        if (data.isEmpty() || !Regex("^[A-Za-z0-9+/]+={0,2}$").matches(data)) {
            throw IllegalArgumentException("$path does not contain decodable binary content. Save images/PDFs with generate_image/create_pdf or upload them as attachments.")
        }
        val bytes = try {
            Base64.decode(data, Base64.DEFAULT)
        } catch (error: Exception) {
            throw IllegalArgumentException("$path does not contain decodable binary content.")
        }
        if (bytes.size > 8_000_000) throw IllegalArgumentException("$path is too large to process (${bytes.size} bytes).")
        return bytes
    }

    /** Literal-host SSRF guard for tool fetches (same residual DNS-rebinding caveat as the web policy). */
    private fun assertPublicHttpUrl(rawUrl: String): URL {
        val parsed = try {
            URL(rawUrl.trim())
        } catch (error: Exception) {
            throw IllegalArgumentException("Invalid URL: $rawUrl")
        }
        val scheme = parsed.protocol.lowercase()
        if (scheme != "http" && scheme != "https") throw IllegalArgumentException("Only http(s) URLs are allowed.")
        val host = parsed.host.lowercase()
        if (host.isBlank() || host == "localhost" || host.endsWith(".local") || host == "metadata.google.internal") {
            throw IllegalArgumentException("That host is not allowed.")
        }
        val ipv4 = Regex("^(\\d{1,3})\\.(\\d{1,3})\\.(\\d{1,3})\\.(\\d{1,3})$").find(host)
        if (ipv4 != null) {
            val parts = ipv4.groupValues.drop(1).map { it.toInt() }
            val a = parts[0]; val b = parts[1]
            val blocked = a == 0 || a == 10 || a == 127 || (a == 172 && b in 16..31) || (a == 192 && b == 168) || (a == 169 && b == 254) || a >= 224
            if (blocked) throw IllegalArgumentException("That host is not allowed.")
        }
        if (host.contains(':')) {
            if (host == "::1" || host.startsWith("fe80:") || host.startsWith("fc") || host.startsWith("fd")) {
                throw IllegalArgumentException("That host is not allowed.")
            }
        }
        return parsed
    }

    private fun resolveWebUrl(href: String, base: String): String? {
        val cleaned = href.trim()
        if (cleaned.isEmpty() || cleaned.startsWith("#") || Regex("^(javascript|mailto|tel|data):", RegexOption.IGNORE_CASE).containsMatchIn(cleaned)) return null
        return try {
            val url = URL(URL(base), cleaned)
            val scheme = url.protocol.lowercase()
            if (scheme == "http" || scheme == "https") url.toString() else null
        } catch (error: Exception) {
            null
        }
    }

    private fun httpGetFollowingRedirects(startUrl: String, accept: String, maxBytes: Int): Triple<ByteArray, String, String> {
        var current = assertPublicHttpUrl(startUrl).toString()
        var redirects = 0
        var result: Triple<ByteArray, String, String>? = null
        while (result == null) {
            val request = Request.Builder()
                .url(current)
                .header("user-agent", "PocketHarness/1.0 (user-enabled research tool)")
                .header("accept", accept)
                .get()
                .build()
            val response = try {
                localHttpClient.newCall(request).execute()
            } catch (error: IOException) {
                throw IllegalStateException("Could not reach $current: ${error.message ?: error.javaClass.simpleName}")
            }
            response.use { resp ->
                val code = resp.code
                if (code in 300..399) {
                    if (redirects >= 5) throw IllegalStateException("Too many redirects for $startUrl.")
                    val location = resp.header("Location") ?: throw IllegalStateException("Remote server returned $code without a Location header.")
                    val next = resolveWebUrl(location, current) ?: throw IllegalArgumentException("Redirected to an unsupported URL.")
                    current = assertPublicHttpUrl(next).toString()
                    redirects += 1
                } else {
                    if (!resp.isSuccessful) throw IllegalStateException("Remote server returned $code for $startUrl.")
                    val body = resp.body ?: throw IllegalStateException("Remote server returned no body for $startUrl.")
                    val declared = body.contentLength()
                    if (declared > maxBytes) throw IllegalStateException("Remote response is too large ($declared bytes).")
                    val bytes = body.bytes()
                    if (bytes.size > maxBytes) throw IllegalStateException("Remote response is too large (${bytes.size} bytes).")
                    result = Triple(bytes, resp.header("Content-Type") ?: "", current)
                }
            }
        }
        return result!!
    }

    private fun httpPostJson(url: String, bodyJson: String, headers: Map<String, String>, client: OkHttpClient): Pair<Int, String> {
        val builder = Request.Builder().url(url).header("content-type", "application/json")
        headers.forEach { (name, value) -> builder.header(name, value) }
        builder.post(bodyJson.toRequestBody(localJsonMediaType))
        val response = try {
            client.newCall(builder.build()).execute()
        } catch (error: IOException) {
            throw IllegalStateException("Could not reach the endpoint: ${error.message ?: error.javaClass.simpleName}")
        }
        return response.use { resp -> resp.code to (resp.body?.string() ?: "") }
    }

    private fun fetchBinaryBytes(url: String, kind: String): ByteArray {
        val cap = if (kind == "pdf") 20_000_000 else 4_000_000
        val (bytes, contentType, _) = httpGetFollowingRedirects(url, if (kind == "pdf") "application/pdf,*/*" else "image/*,*/*", cap)
        val type = contentType.lowercase()
        if (kind == "image" && !type.contains("image/") && sniffImageMime(bytes) == null) {
            throw IllegalArgumentException("That URL did not return an image.")
        }
        if (kind == "pdf" && !type.contains("pdf") && !bytes.decodeToString(0, minOf(5, bytes.size), Charsets.ISO_8859_1).startsWith("%PDF-")) {
            throw IllegalArgumentException("That URL did not return a PDF.")
        }
        return bytes
    }

    private fun decodeHtmlText(value: String): String {
        val named = mapOf("amp" to "&", "lt" to "<", "gt" to ">", "quot" to "\"", "#39" to "'", "apos" to "'", "nbsp" to " ")
        val stripped = value.replace(Regex("<[^>]+>"), "")
        val decoded = Regex("&(#x[0-9a-fA-F]+|#\\d+|[a-zA-Z]+);").replace(stripped) { match ->
            val key = match.groupValues[1]
            named[key] ?: when {
                key.startsWith("#x") || key.startsWith("#X") -> runCatching { String(Character.toChars(key.substring(2).toInt(16))) }.getOrNull() ?: match.value
                key.startsWith("#") -> runCatching { String(Character.toChars(key.substring(1).toInt())) }.getOrNull() ?: match.value
                else -> match.value
            }
        }
        return decoded.replace(Regex("\\s+"), " ").trim()
    }

    private fun unwrapDdGRedirect(target: String): String {
        return try {
            val parsed = URL(URL("https://duckduckgo.com"), target)
            val query = parsed.query
            val forwarded = query?.split('&')?.firstOrNull { it.startsWith("uddg=") }?.substringAfter('=')
            if (!forwarded.isNullOrEmpty()) URLDecoder.decode(forwarded, "UTF-8") else parsed.toString()
        } catch (error: Exception) {
            target
        }
    }

    private fun parseDuckHtmlResults(text: String): List<Triple<String, String, String>> {
        val blocks = text.split("class=\"result results_links").drop(1).take(8)
        return blocks.flatMap { block ->
            val link = Regex("class=\"result__a\"[^>]*href=\"([^\"]+)\"[^>]*>([\\s\\S]*?)</a>", RegexOption.DOT_MATCHES_ALL).find(block)
                ?: Regex("href=\"([^\"]+)\"[^>]*class=\"result__a\"[^>]*>([\\s\\S]*?)</a>", RegexOption.DOT_MATCHES_ALL).find(block)
                ?: return@flatMap emptyList()
            val snippet = Regex("class=\"result__snippet\"[^>]*>([\\s\\S]*?)</(?:a|div)>", RegexOption.DOT_MATCHES_ALL).find(block)?.groupValues?.get(1) ?: ""
            listOf(Triple(decodeHtmlText(link.groupValues[2]), unwrapDdGRedirect(decodeHtmlText(link.groupValues[1])), decodeHtmlText(snippet)))
        }
    }

    private fun parseDuckLiteResults(text: String): List<Triple<String, String, String>> {
        val both = setOf(RegexOption.IGNORE_CASE, RegexOption.DOT_MATCHES_ALL)
        val snippets = Regex("class=['\"]result-snippet['\"][^>]*>([\\s\\S]*?)</td>", both).findAll(text).map { decodeHtmlText(it.groupValues[1]) }.toList()
        val results = mutableListOf<Triple<String, String, String>>()
        for (anchor in Regex("<a\\b([^>]*)>([\\s\\S]*?)</a>", both).findAll(text)) {
            val attributes = anchor.groupValues[1]
            if (!Regex("class=['\"]result-link['\"]", RegexOption.IGNORE_CASE).containsMatchIn(attributes)) continue
            val href = Regex("href=\"([^\"]*)\"", RegexOption.IGNORE_CASE).find(attributes)?.groupValues?.get(1)
                ?: Regex("href='([^']*)'", RegexOption.IGNORE_CASE).find(attributes)?.groupValues?.get(1)
                ?: continue
            results.add(Triple(decodeHtmlText(anchor.groupValues[2]), unwrapDdGRedirect(decodeHtmlText(href)), snippets.getOrElse(results.size) { "" }))
            if (results.size >= 8) break
        }
        return results
    }

    private fun searchDuckDuckGoLocal(query: String): String {
        val failures = mutableListOf<String>()
        val endpoints = listOf("html.duckduckgo.com" to "https://html.duckduckgo.com/html/", "lite.duckduckgo.com" to "https://lite.duckduckgo.com/lite/")
        for ((label, endpoint) in endpoints) {
            try {
                val url = "$endpoint?q=${java.net.URLEncoder.encode(query, "UTF-8")}"
                val (bytes, _, _) = httpGetFollowingRedirects(url, "text/html", 2_000_000)
                val text = bytes.decodeToString(Charsets.UTF_8)
                val results = if (label.startsWith("html")) parseDuckHtmlResults(text) else parseDuckLiteResults(text)
                if (results.isNotEmpty()) {
                    val body = results.mapIndexed { index, result -> "${index + 1}. ${result.first}\n${result.second}\n${result.third.ifEmpty { "No snippet returned." }}" }.joinToString("\n\n")
                    return "DuckDuckGo results for $query ($label):\n\n$body"
                }
                failures.add("$label: markup returned no parseable results")
            } catch (error: Exception) {
                failures.add("$label: ${error.message ?: "request failed"}")
            }
        }
        throw IllegalStateException("DuckDuckGo search is unavailable right now (${failures.distinct().joinToString("; ")}). The shared endpoint is usually rate limiting the server. Retry in a minute, or answer from sources with web_fetch.")
    }

    private fun scrapeHtmlLocal(html: String, finalUrl: String): String {
        val opts = setOf(RegexOption.IGNORE_CASE, RegexOption.DOT_MATCHES_ALL)
        val title = decodeHtmlText(Regex("<title[^>]*>([\\s\\S]*?)</title>", opts).find(html)?.groupValues?.get(1) ?: "")
        val metaDescription = decodeHtmlText(
            Regex("<meta[^>]+(?:name|property)=[\"'](?:description|og:description)[\"'][^>]+content=[\"']([^\"']*)[\"']", opts).find(html)?.groupValues?.get(1)
                ?: Regex("<meta[^>]+content=[\"']([^\"']*)[\"'][^>]+(?:name|property)=[\"'](?:description|og:description)[\"']", opts).find(html)?.groupValues?.get(1)
                ?: ""
        )
        val headings = mutableListOf<String>()
        for (match in Regex("<h([1-3])\\b[^>]*>([\\s\\S]*?)</h\\1>", opts).findAll(html)) {
            val text = decodeHtmlText(match.groupValues[2])
            if (text.isNotEmpty()) headings.add("${"#".repeat(match.groupValues[1].toInt())} $text")
            if (headings.size >= 20) break
        }
        val links = mutableListOf<Pair<String, String>>()
        val seenLinks = mutableSetOf<String>()
        for (match in Regex("<a\\b[^>]*href=[\"']([^\"']+)[\"'][^>]*>([\\s\\S]*?)</a>", opts).findAll(html)) {
            val url = resolveWebUrl(match.groupValues[1], finalUrl) ?: continue
            if (!seenLinks.add(url)) continue
            links.add(decodeHtmlText(match.groupValues[2]).take(80) to url)
            if (links.size >= 50) break
        }
        val images = mutableListOf<String>()
        val seenImages = mutableSetOf<String>()
        for (match in Regex("<img\\b[^>]*src=[\"']([^\"']+)[\"']", opts).findAll(html)) {
            val url = resolveWebUrl(match.groupValues[1], finalUrl) ?: continue
            if (!seenImages.add(url)) continue
            images.add(url)
            if (images.size >= 20) break
        }
        val bodyText = decodeHtmlText(
            html.replace(Regex("<script\\b[\\s\\S]*?</script>", RegexOption.IGNORE_CASE), " ")
                .replace(Regex("<style\\b[\\s\\S]*?</style>", RegexOption.IGNORE_CASE), " ")
                .replace(Regex("</(?:p|div|li|h[1-6]|tr|section|article)>", RegexOption.IGNORE_CASE), "\n")
        )
        val sections = mutableListOf("URL: $finalUrl")
        if (title.isNotEmpty()) sections.add("Title: $title")
        if (metaDescription.isNotEmpty()) sections.add("Description: ${metaDescription.take(500)}")
        if (headings.isNotEmpty()) sections.add("Headings:\n${headings.joinToString("\n")}")
        if (links.isNotEmpty()) sections.add("Links (${links.size}):\n${links.joinToString("\n") { "- ${it.first.ifEmpty { it.second }} → ${it.second}" }}")
        if (images.isNotEmpty()) sections.add("Images (${images.size}):\n${images.joinToString("\n") { "- $it" }}")
        sections.add("--- Text ---\n${bodyText.take(60_000)}${if (bodyText.length > 60_000) "\n… content truncated …" else ""}")
        return sections.joinToString("\n\n")
    }

    private fun executeWebTool(name: String, input: JsonObject): String {
        if (name == "web_search") {
            val query = input.str("query").trim()
            if (query.isEmpty()) throw IllegalArgumentException("web_search requires a non-empty query.")
            return searchDuckDuckGoLocal(query)
        }
        if (name == "web_fetch" || name == "web_scrape") {
            val url = input.strOrNull("url") ?: throw IllegalArgumentException("$name requires a URL.")
            val (bytes, contentType, finalUrl) = httpGetFollowingRedirects(url, "text/html,text/plain,application/json", 3_000_000)
            val text = bytes.decodeToString(Charsets.UTF_8)
            val type = contentType.lowercase()
            if (!type.contains("html")) {
                return "URL: $finalUrl\nContent-Type: $contentType\n\n${text.take(60_000)}${if (text.length > 60_000) "\n… content truncated …" else ""}"
            }
            if (name == "web_scrape") return scrapeHtmlLocal(text, finalUrl)
            val cleaned = decodeHtmlText(
                text.replace(Regex("<script\\b[\\s\\S]*?</script>", RegexOption.IGNORE_CASE), " ")
                    .replace(Regex("<style\\b[\\s\\S]*?</style>", RegexOption.IGNORE_CASE), " ")
                    .replace(Regex("</(?:p|div|li|h[1-6]|tr)>", RegexOption.IGNORE_CASE), "\n")
            )
            return "URL: $finalUrl\nContent-Type: $contentType\n\n${cleaned.take(60_000)}${if (cleaned.length > 60_000) "\n… content truncated …" else ""}"
        }
        throw IllegalArgumentException("Unknown web tool: $name")
    }

    private fun executeExaSearch(input: JsonObject, apiKey: String): String {
        val key = apiKey.trim()
        if (key.isEmpty()) throw IllegalStateException("Exa search is not configured. Add your Exa API key in Capabilities settings.")
        val query = input.str("query").trim().take(500)
        if (query.isEmpty()) throw IllegalArgumentException("exa_search requires a non-empty query.")
        val numResults = (jsonIntOrNull(input, "numResults") ?: 5).coerceIn(1, 10)
        val includeDomains = (input.arr("includeDomains") ?: buildJsonArray {})
            .mapNotNull { (it as? JsonPrimitive)?.contentOrNull }
            .map { it.trim().lowercase() }
            .filter { Regex("^[a-z0-9.-]+\\.[a-z]{2,}$").matches(it) }
            .take(8)
        val body = buildJsonObject {
            put("query", JsonPrimitive(query))
            put("numResults", JsonPrimitive(numResults))
            put("type", JsonPrimitive("auto"))
            if (includeDomains.isNotEmpty()) put("includeDomains", buildJsonArray { includeDomains.forEach { add(JsonPrimitive(it)) } })
            put("contents", buildJsonObject { put("highlights", buildJsonObject { put("maxCharacters", JsonPrimitive(800)) }) })
        }.toString()
        val (code, text) = httpPostJson("https://api.exa.ai/search", body, mapOf("x-api-key" to key), localHttpClient)
        if (code !in 200..299) throw IllegalStateException("Exa search failed with HTTP $code: ${text.take(300)}")
        val parsed = try {
            localJson.parseToJsonElement(text) as? JsonObject
        } catch (error: Exception) {
            null
        } ?: throw IllegalStateException("Exa search returned an unreadable response.")
        val results = (parsed.arr("results") ?: buildJsonArray {})
            .mapNotNull { it as? JsonObject }
            .filter { it.strOrNull("url") != null }
        if (results.isEmpty()) return "Exa found no results for \"$query\"."
        val formatted = results.mapIndexed { index, item ->
            val url = item.str("url")
            val highlight = (item.arr("highlights") ?: buildJsonArray {})
                .mapNotNull { (it as? JsonPrimitive)?.contentOrNull }
                .joinToString(" ").trim()
                .ifEmpty { item.str("text").trim().take(800) }
            val meta = listOf(item.strOrNull("publishedDate"), item.strOrNull("author")).filterNotNull().joinToString(" · ")
            buildString {
                append("${index + 1}. ${item.str("title").ifBlank { url }}\n$url")
                if (meta.isNotEmpty()) append("\n$meta")
                if (highlight.isNotEmpty()) append("\n$highlight")
            }
        }.joinToString("\n\n")
        return "Exa results for $query:\n\n$formatted".take(30_000)
    }

    private suspend fun resolveImageSource(projectId: String, input: JsonObject): Triple<ByteArray, String, String> {
        val pathValue = input.strOrNull("path")?.takeIf { it.isNotBlank() }
        val urlValue = input.strOrNull("url")?.takeIf { it.isNotBlank() }
        if ((pathValue == null) == (urlValue == null)) throw IllegalArgumentException("Provide exactly one of path or url.")
        if (pathValue != null) {
            val path = cleanPath(JsonPrimitive(pathValue))
            val file = findFile(projectId, path) ?: throw IllegalArgumentException("File not found: $path")
            val bytes = decodeStoredBinary(file.str("content"), path)
            return Triple(bytes, sniffImageMime(bytes) ?: mimeForMediaPath(path), path)
        }
        val url = urlValue!!
        val bytes = fetchBinaryBytes(url, "image")
        return Triple(bytes, sniffImageMime(bytes) ?: "image/png", url)
    }

    private fun callVisionLocal(connection: LocalProviderConnection, prompt: String, images: List<Triple<ByteArray, String, String>>): String {
        val content = buildJsonArray {
            add(buildJsonObject { put("type", "text"); put("text", prompt) })
            images.forEach { image ->
                val dataB64 = Base64.encodeToString(image.first, Base64.NO_WRAP)
                if (connection.protocol == "anthropic") {
                    add(buildJsonObject {
                        put("type", "image")
                        put("source", buildJsonObject { put("type", "base64"); put("media_type", image.second); put("data", dataB64) })
                    })
                } else {
                    add(buildJsonObject {
                        put("type", "image_url")
                        put("image_url", buildJsonObject { put("url", "data:${image.second};base64,$dataB64") })
                    })
                }
            }
        }
        val reply = LocalProviderClient.callProvider(
            connection = connection,
            system = "You are a precise vision assistant. Answer from the image itself; say plainly when something is not readable.",
            messages = buildJsonArray { add(buildJsonObject { put("role", "user"); put("content", content) }) },
            tools = emptyList(),
            maxTokens = 2500,
        )
        return reply.text.trim().ifEmpty { "(The vision model returned no text.)" }
    }

    private suspend fun executeMediaReadTool(projectId: String, name: String, input: JsonObject, connection: LocalProviderConnection): String {
        if (name == "analyze_image" || name == "ocr_image") {
            val image = resolveImageSource(projectId, input)
            if (name == "ocr_image") {
                val language = input.strOrNull("language")?.takeIf { it.isNotBlank() }
                val languagePart = if (language != null) " (expected language: $language)" else ""
                val prompt = "Transcribe ALL text visible in this image (${image.third}) verbatim$languagePart. Preserve line breaks and reading order. Output only the transcription, with no commentary. Mark illegible runs as [illegible]."
                return callVisionLocal(connection, prompt, listOf(image))
            }
            val question = input.strOrNull("question")?.takeIf { it.isNotBlank() }?.take(1000)
                ?: "Describe this image in detail: what it shows, any text, objects, layout, and notable details."
            return callVisionLocal(connection, "Image source: ${image.third}\nQuestion: $question", listOf(image))
        }
        if (name == "read_pdf") {
            val pathValue = input.strOrNull("path")?.takeIf { it.isNotBlank() }
            val urlValue = input.strOrNull("url")?.takeIf { it.isNotBlank() }
            if ((pathValue == null) == (urlValue == null)) throw IllegalArgumentException("Provide exactly one of path or url.")
            val bytes: ByteArray
            val label: String
            if (pathValue != null) {
                val path = cleanPath(JsonPrimitive(pathValue))
                val file = findFile(projectId, path) ?: throw IllegalArgumentException("File not found: $path")
                bytes = decodeStoredBinary(file.str("content"), path)
                label = path
            } else {
                label = urlValue!!
                bytes = fetchBinaryBytes(label, "pdf")
            }
            val maxPages = (jsonIntOrNull(input, "maxPages") ?: 10).coerceIn(1, 20)
            val (pages, rawText) = extractPdfTextContent(bytes)
            val text = rawText.lines().joinToString("\n") { it.replace(Regex("[ \\t]+"), " ").trim() }.trim()
            val truncated = pages > maxPages || text.length > 60_000
            val note = if (text.length < 20) "\n\nNote: little or no text layer was found. This looks like a scanned/image PDF; render pages to images and use ocr_image for those." else ""
            return "PDF: $label\nPages: $pages${if (truncated) " (output truncated)" else ""}\n\n${text.take(60_000)}$note"
        }
        throw IllegalArgumentException("Unknown media tool: $name")
    }

    private fun tryInflatePdfStream(raw: ByteArray): ByteArray? {
        return try {
            InflaterInputStream(ByteArrayInputStream(raw)).use { it.readBytes() }
        } catch (error: Exception) {
            null
        }
    }

    private fun parseLiteralString(content: String, start: Int): Pair<String, Int> {
        val out = StringBuilder()
        var index = start + 1
        var depth = 1
        while (index < content.length && depth > 0) {
            val ch = content[index]
            when {
                ch == '\\' && index + 1 < content.length -> {
                    val next = content[index + 1]
                    when (next) {
                        'n' -> { out.append('\n'); index += 2 }
                        'r' -> { out.append('\r'); index += 2 }
                        't' -> { out.append('\t'); index += 2 }
                        'b' -> { out.append(8.toChar()); index += 2 }
                        'f' -> { out.append(12.toChar()); index += 2 }
                        '(', ')', '\\' -> { out.append(next); index += 2 }
                        '\n' -> index += 2
                        '\r' -> { index += 2; if (index < content.length && content[index] == '\n') index += 1 }
                        in '0'..'7' -> {
                            var end = index + 1
                            var value = 0
                            var digits = 0
                            while (end < content.length && digits < 3 && content[end] in '0'..'7') {
                                value = value * 8 + (content[end] - '0')
                                end += 1; digits += 1
                            }
                            out.append(value.toChar())
                            index = end
                        }
                        else -> { out.append(next); index += 2 }
                    }
                }
                ch == '(' -> { depth += 1; out.append(ch); index += 1 }
                ch == ')' -> {
                    depth -= 1
                    if (depth > 0) out.append(ch)
                    index += 1
                }
                else -> { out.append(ch); index += 1 }
            }
        }
        return out.toString() to index
    }

    private fun decodeHexPdfString(hex: String): String {
        val cleaned = hex.replace(Regex("\\s+"), "")
        if (cleaned.isEmpty()) return ""
        val padded = if (cleaned.length % 2 == 1) cleaned + "0" else cleaned
        val bytes = ByteArray(padded.length / 2)
        for (i in bytes.indices) {
            bytes[i] = padded.substring(i * 2, i * 2 + 2).toIntOrNull(16)?.toByte() ?: 0
        }
        if (bytes.size >= 2 && bytes[0] == 0xFE.toByte() && bytes[1] == 0xFF.toByte()) {
            val decoded = bytes.decodeToString(Charsets.UTF_16BE)
            return if (decoded.isNotEmpty() && decoded[0].code == 0xFEFF) decoded.substring(1) else decoded
        }
        return bytes.decodeToString(Charsets.ISO_8859_1)
    }

    private fun extractTextOperators(content: String): String {
        val out = StringBuilder()
        var index = 0
        while (index < content.length) {
            val ch = content[index]
            when {
                ch == '(' -> {
                    val (text, next) = parseLiteralString(content, index)
                    var look = next
                    while (look < content.length && content[look].isWhitespace()) look += 1
                    when {
                        content.startsWith("Tj", look) -> { out.append(text); index = look + 2 }
                        look < content.length && (content[look].code == 39 || content[look].code == 34) -> { out.append('\n').append(text); index = look + 1 }
                        else -> index = next
                    }
                }
                ch == '<' && index + 1 < content.length && content[index + 1] != '<' -> {
                    val end = content.indexOf('>', index)
                    if (end < 0) {
                        index = content.length
                    } else {
                        var look = end + 1
                        while (look < content.length && content[look].isWhitespace()) look += 1
                        if (content.startsWith("Tj", look)) {
                            out.append(decodeHexPdfString(content.substring(index + 1, end)))
                            index = look + 2
                        } else {
                            index = end + 1
                        }
                    }
                }
                ch == '[' -> {
                    val sb = StringBuilder()
                    var depth = 1
                    var cursor = index + 1
                    while (cursor < content.length && depth > 0) {
                        when (content[cursor]) {
                            '(' -> {
                                val (text, next) = parseLiteralString(content, cursor)
                                sb.append(text)
                                cursor = next
                            }
                            '<' -> {
                                if (cursor + 1 < content.length && content[cursor + 1] == '<') {
                                    depth += 1; cursor += 2
                                } else {
                                    val end = content.indexOf('>', cursor)
                                    if (end < 0) { cursor = content.length } else { sb.append(decodeHexPdfString(content.substring(cursor + 1, end))); cursor = end + 1 }
                                }
                            }
                            '[' -> { depth += 1; cursor += 1 }
                            ']' -> { depth -= 1; cursor += 1 }
                            else -> cursor += 1
                        }
                    }
                    var look = cursor
                    while (look < content.length && content[look].isWhitespace()) look += 1
                    if (content.startsWith("TJ", look)) {
                        out.append(sb)
                        index = look + 2
                    } else {
                        index = cursor
                    }
                }
                ch == 'T' && index + 1 < content.length && content[index + 1] == '*' -> {
                    out.append('\n')
                    index += 2
                }
                else -> index += 1
            }
        }
        return out.toString()
    }

    private fun extractPdfTextContent(bytes: ByteArray): Pair<Int, String> {
        val latin = bytes.decodeToString(Charsets.ISO_8859_1)
        val pageCount = Regex("/Type\\s*/Page(?![A-Za-z])").findAll(latin).count().coerceAtLeast(1)
        val texts = mutableListOf<String>()
        for (match in Regex("stream\\r?\\n(.*?)\\r?\\nendstream", RegexOption.DOT_MATCHES_ALL).findAll(latin)) {
            val raw = match.groupValues[1].toByteArray(Charsets.ISO_8859_1)
            val decoded = tryInflatePdfStream(raw) ?: raw
            val content = decoded.decodeToString(Charsets.ISO_8859_1)
            val text = extractTextOperators(content)
            if (text.isNotBlank()) texts.add(text)
        }
        return pageCount to texts.joinToString("\n")
    }

    private fun createLocalPdfBytes(title: String, content: String): ByteArray {
        fun escapePdf(value: String): String = buildString {
            for (raw in value) {
                val ch = if (raw.code in 0x20..0x7E) raw else '?'
                when (ch) {
                    '\\' -> append("\\\\")
                    '(' -> append("\\(")
                    ')' -> append("\\)")
                    else -> append(ch)
                }
            }
        }
        fun wrapLocal(line: String): List<String> {
            val trimmed = line.trim()
            if (trimmed.isEmpty()) return listOf("")
            val result = mutableListOf<String>()
            var current = ""
            for (word in trimmed.split(Regex("\\s+"))) {
                if (word.length > 85) {
                    if (current.isNotEmpty()) { result.add(current); current = "" }
                    var start = 0
                    while (start < word.length) {
                        result.add(word.substring(start, minOf(start + 85, word.length)))
                        start += 85
                    }
                    continue
                }
                if (current.isEmpty()) current = word
                else if (current.length + 1 + word.length <= 85) current = "$current $word"
                else { result.add(current); current = word }
            }
            if (current.isNotEmpty()) result.add(current)
            return result.ifEmpty { listOf("") }
        }
        val allLines = mutableListOf<String>()
        if (title.isNotBlank()) { allLines.add(title.trim()); allLines.add("") }
        content.replace("\r\n", "\n").replace("\r", "\n").split("\n").forEach { allLines.addAll(wrapLocal(it)) }
        val pages = allLines.chunked(43).ifEmpty { listOf(listOf("")) }
        val objects = mutableMapOf<Int, String>()
        val pageRefs = mutableListOf<Int>()
        val contentRefs = mutableListOf<Int>()
        var nextRef = 4
        for (page in pages) {
            pageRefs.add(nextRef); contentRefs.add(nextRef + 1); nextRef += 2
        }
        objects[1] = "<< /Type /Catalog /Pages 2 0 R >>"
        objects[2] = "<< /Type /Pages /Kids [${pageRefs.joinToString(" ") { "$it 0 R" }}] /Count ${pages.size} >>"
        objects[3] = "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>"
        pages.forEachIndexed { pageIndex, lines ->
            val pageRef = pageRefs[pageIndex]
            val contentRef = contentRefs[pageIndex]
            objects[pageRef] = "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents $contentRef 0 R /Resources << /Font << /F1 3 0 R >> >> >>"
            val commands = buildString {
                append("BT /F1 11 Tf 15 TL 64 728 Td")
                lines.forEach { append("\n(").append(escapePdf(it)).append(") Tj T*") }
                append("\nET")
            }
            objects[contentRef] = "<< /Length ${commands.toByteArray(Charsets.ISO_8859_1).size} >>\nstream\n$commands\nendstream"
        }
        val output = StringBuilder("%PDF-1.4\n")
        val offsets = mutableListOf(0)
        for (ref in 1 until nextRef) {
            offsets.add(output.toString().toByteArray(Charsets.ISO_8859_1).size)
            output.append("$ref 0 obj\n").append(objects[ref]).append("\nendobj\n")
        }
        val xrefStart = output.toString().toByteArray(Charsets.ISO_8859_1).size
        output.append("xref\n0 $nextRef\n0000000000 65535 f \n")
        for (ref in 1 until nextRef) {
            output.append(offsets[ref].toString().padStart(10, '0')).append(" 00000 n \n")
        }
        output.append("trailer\n<< /Size $nextRef /Root 1 0 R >>\nstartxref\n$xrefStart\n%%EOF\n")
        return output.toString().toByteArray(Charsets.ISO_8859_1)
    }

    private suspend fun previewMediaMutation(projectId: String, name: String, input: JsonObject): JsonObject {
        val path = defaultMediaPath(name, input)
        val existing = findFile(projectId, path)
        val before = existing?.str("content")?.let { if (it.startsWith("base64:")) "[binary content, ${it.length} chars]" else it }
        val after = if (name == "generate_image") {
            val prompt = input.str("prompt").trim()
            if (prompt.isEmpty()) throw IllegalArgumentException("generate_image requires a prompt.")
            val model = input.strOrNull("model")?.takeIf { it.isNotBlank() } ?: "gpt-image-1"
            "Generate an image ($model) and save it to $path:\n\n${prompt.take(2000)}"
        } else {
            val content = input.str("content")
            if (content.isBlank()) throw IllegalArgumentException("create_pdf requires non-empty content.")
            if (content.length > 60_000) throw IllegalArgumentException("Keep PDF content under 60,000 characters per call.")
            val title = input.strOrNull("title")?.takeIf { it.isNotBlank() }
            val titlePart = if (title != null) " titled \"$title\"" else ""
            "Create a PDF at $path$titlePart from this text:\n\n${content.take(4000)}"
        }
        val verb = if (before == null) "Create" else "Replace"
        return buildJsonObject {
            put("path", JsonPrimitive(path))
            put("diff", JsonPrimitive("$verb $path\n\n$after"))
        }
    }

    private suspend fun upsertBinaryFile(projectId: String, path: String, dataB64: String) {
        val content = "base64:$dataB64"
        if (content.length > 4_000_000) throw IllegalArgumentException("Generated file is too large to store in the project (over ~3 MB encoded).")
        val existing = findFile(projectId, path)
        if (existing != null) {
            val map = existing.toMutableMap().apply {
                put("content", JsonPrimitive(content))
                put("updatedAt", JsonPrimitive(nowIso()))
            }
            store.put("file", existing.str("id"), JsonObject(map))
        } else {
            val id = newId()
            val timestamp = nowIso()
            store.put("file", id, buildJsonObject {
                put("id", id); put("projectId", projectId); put("path", path); put("content", content)
                put("createdAt", timestamp); put("updatedAt", timestamp)
            })
        }
    }

    private suspend fun commitMediaMutation(projectId: String, name: String, input: JsonObject, connection: LocalProviderConnection): String {
        val path = defaultMediaPath(name, input)
        if (name == "create_pdf") {
            val content = input.str("content")
            if (content.isBlank()) throw IllegalArgumentException("create_pdf requires non-empty content.")
            val bytes = createLocalPdfBytes(input.str("title"), content)
            upsertBinaryFile(projectId, path, Base64.encodeToString(bytes, Base64.NO_WRAP))
            return "Created PDF $path (${bytes.size} bytes). Open it in the Files tab to preview/download."
        }
        if (name == "generate_image") {
            if (connection.protocol != "openai") {
                throw IllegalArgumentException("Image generation requires an OpenAI-compatible provider (Anthropic Messages API has no image endpoint). Switch the provider or use analyze_image/ocr_image instead.")
            }
            val prompt = input.str("prompt").trim().take(2000)
            if (prompt.isEmpty()) throw IllegalArgumentException("generate_image requires a prompt.")
            val modelRaw = input.strOrNull("model")?.trim() ?: ""
            val model = if (Regex("^[A-Za-z0-9._-]{1,80}$").matches(modelRaw)) modelRaw else "gpt-image-1"
            val sizeRaw = input.strOrNull("size")?.trim() ?: ""
            val size = if (sizeRaw in setOf("1024x1024", "1024x1792", "1792x1024")) sizeRaw else "1024x1024"
            val endpoint = "${connection.baseUrl.trimEnd('/')}/images/generations"
            val body = buildJsonObject {
                put("model", JsonPrimitive(model))
                put("prompt", JsonPrimitive(prompt))
                put("size", JsonPrimitive(size))
                put("n", JsonPrimitive(1))
            }.toString()
            val (code, text) = httpPostJson(endpoint, body, mapOf("authorization" to "Bearer ${connection.apiKey}"), localImageHttpClient)
            if (code !in 200..299) throw IllegalStateException("Image generation failed with HTTP $code: ${text.take(400)}")
            val parsed = try {
                localJson.parseToJsonElement(text) as? JsonObject
            } catch (error: Exception) {
                null
            } ?: throw IllegalStateException("Image generation returned an unreadable response.")
            val first = (parsed.arr("data") ?: buildJsonArray {}).firstOrNull() as? JsonObject
                ?: throw IllegalStateException("Image generation returned no image data.")
            val b64 = first.strOrNull("b64_json")?.takeIf { it.isNotBlank() }
            val dataB64 = if (b64 != null) {
                b64
            } else {
                val url = first.strOrNull("url")?.takeIf { it.isNotBlank() }
                    ?: throw IllegalStateException("Image generation returned neither base64 data nor a URL.")
                Base64.encodeToString(fetchBinaryBytes(url, "image"), Base64.NO_WRAP)
            }
            upsertBinaryFile(projectId, path, dataB64)
            return "Generated image saved to $path ($model, $size). Open it in the Files tab to view/download."
        }
        throw IllegalArgumentException("Unknown media mutation: $name")
    }
}
