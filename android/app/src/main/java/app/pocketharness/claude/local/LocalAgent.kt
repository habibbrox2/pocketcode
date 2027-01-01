package app.pocketharness.claude.local

import app.pocketharness.claude.backup.BackupRuntime
import java.util.concurrent.ConcurrentHashMap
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

val DEFAULT_LOCAL_SYSTEM_PROMPT = """You are Claude Code operating inside a local Android coding harness. Work directly on the user's virtual project with the supplied tools.
Rules:
- Inspect before editing. Use list_files, read_file, search_files, and symbol_outline to ground every change.
- Make focused, complete changes. Prefer patch_file for existing files and write_file for new files or deliberate full rewrites.
- Write and delete operations require explicit human approval. Never claim a mutation succeeded before its tool result confirms it.
- Use run_checks after meaningful edits. It performs static hygiene checks, not a compiler or terminal.
- Keep responses concise on a phone: explain what changed, identify paths, report checks honestly, and mention remaining risks.
- Call one tool at a time when practical. Never repeat a rejected mutation unless the user asks."""

private val MUTATING_TOOLS = setOf("write_file", "patch_file", "delete_file")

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
                put("mode", if (mode == "reasoning") "reasoning" else "fast")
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
        val fileTools = if (preferences.bool("fileTools", true)) BASE_TOOLS else BASE_TOOLS.filter { it.name !in MUTATING_TOOLS }
        val connectorRefs = if (preferences.bool("networkEgress", false) && preferences.bool("connectorDiscovery", true)) {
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
        val tools = fileTools + connectorTools
        val state = stateOf(run)
        val pendingRecovery = state["pendingResults"] as? JsonArray
        if (pendingRecovery != null && pendingRecovery.isNotEmpty()) {
            state["messages"] = appendToolResults(connection.protocol, state["messages"] as JsonArray, pendingRecovery)
            state["pendingResults"] = buildJsonArray { }
        }
        val mode = state["mode"]?.let { (it as? JsonPrimitive)?.contentOrNull } ?: "fast"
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
                    system = session.str("systemPrompt").ifBlank { DEFAULT_LOCAL_SYSTEM_PROMPT },
                    messages = (state["messages"] as? JsonArray) ?: buildJsonArray { },
                    tools = tools,
                    maxTokens = if (mode == "reasoning") {
                        minOf(64_000, maxOf(connection.maxTokens * 2, 8192))
                    } else {
                        connection.maxTokens
                    },
                    mode = mode,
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
                if ((call.name in MUTATING_TOOLS && preferences.bool("fileTools", true)) || remoteNeedsApproval) {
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
}
