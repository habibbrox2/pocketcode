package app.pocketharness.claude.local

import android.content.Context
import app.pocketharness.claude.backup.BackupRuntime
import io.ktor.http.ContentType
import io.ktor.http.HttpHeaders
import io.ktor.http.HttpStatusCode
import io.ktor.server.application.*
import io.ktor.server.cio.CIO
import io.ktor.server.engine.embeddedServer
import io.ktor.server.request.*
import io.ktor.server.response.header
import io.ktor.server.response.respondBytes
import io.ktor.server.response.respondText
import io.ktor.server.routing.delete
import io.ktor.server.routing.get
import io.ktor.server.routing.patch
import io.ktor.server.routing.post
import io.ktor.server.routing.put
import io.ktor.server.routing.route
import io.ktor.server.routing.routing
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

object LocalServer {
    const val HOST = "127.0.0.1"
    const val PORT = 4317

    @Volatile
    private var started = false

    fun start(context: Context) {
        if (started) return
        synchronized(this) {
            if (started) return
            val appContext = context.applicationContext
            BackupRuntime.init(appContext)
            val store = LocalStore(appContext)
            val engine = LocalAgentEngine(store)
            val assets = appContext.assets
            embeddedServer(CIO, host = HOST, port = PORT) {
                routing {
                    apiRoutes(store, engine)
                    staticRoutes(assets)
                }
            }.start(wait = false)
            started = true
        }
    }
}

private suspend fun respondJson(call: ApplicationCall, body: JsonObject, status: HttpStatusCode = HttpStatusCode.OK) {
    call.respondText(body.toString(), ContentType.Application.Json, status)
}

private fun errorJson(error: Throwable): JsonObject = buildJsonObject {
    put("error", error.message ?: "Unexpected local server error")
}

private suspend fun api(call: ApplicationCall, block: suspend () -> JsonObject) {
    try {
        respondJson(call, block())
    } catch (error: Throwable) {
        respondJson(call, errorJson(error), HttpStatusCode.BadRequest)
    }
}

private suspend fun ApplicationCall.bodyObject(): JsonObject {
    val text = receiveText()
    return if (text.isBlank()) buildJsonObject { } else parseJsonObject(text)
}

private fun bodyString(body: JsonObject, key: String, max: Int = 20_000): String {
    val value = body.strOrNull(key)?.trim().orEmpty()
    if (value.isEmpty()) throw IllegalArgumentException("$key is required.")
    if (value.length > max) throw IllegalArgumentException("$key is too long.")
    return value
}

private suspend fun buildBootstrap(store: LocalStore, engine: LocalAgentEngine, requestedSessionId: String?): JsonObject {
    store.ensureSeed()
    val providers = store.list("provider").sortedBy { it.str("createdAt") }
    val projectRows = store.list("project").sortedBy { it.str("createdAt") }
    val fileRows = store.list("file")
    var sessionRows = store.list("session").sortedByDescending { it.str("updatedAt") }.take(40)
    if (sessionRows.isEmpty()) {
        val projectId = projectRows.firstOrNull()?.str("id").orEmpty()
        val created = engine.createSession(projectId, providers.firstOrNull { it.bool("isActive") }?.str("id"))
        sessionRows = listOf(created)
    }
    val activeRow = sessionRows.firstOrNull { it.str("id") == requestedSessionId } ?: sessionRows.firstOrNull()
    val messageRows = store.list("message").filter { it.str("sessionId") == activeRow?.str("id") }
        .sortedBy { it.int("sequence") }.take(400)
    val runRows = store.list("run").filter { it.str("sessionId") == activeRow?.str("id") }
        .sortedByDescending { it.str("startedAt") }.take(40)
    val pendingRows = store.list("toolAction").filter {
        it.str("sessionId") == activeRow?.str("id") && it.str("status") == "pending"
    }.sortedBy { it.str("createdAt") }
    val preferences = store.preferences()
    val memories = store.list("memory").sortedBy { it.str("createdAt") }
    val connectors = store.list("connector").sortedBy { it.str("createdAt") }

    return buildJsonObject {
        put("providers", buildJsonArray { providers.forEach { add(store.providerDto(it)) } })
        put("projects", buildJsonArray {
            projectRows.forEach { project ->
                add(store.projectDto(project, fileRows.filter { it.str("projectId") == project.str("id") }))
            }
        })
        put("sessions", buildJsonArray { sessionRows.forEach { add(store.sessionDto(it)) } })
        put("activeSession", if (activeRow == null) JsonNull else store.sessionDto(activeRow, buildJsonObject {
            put("messages", buildJsonArray { messageRows.forEach { add(store.messageDto(it)) } })
            put("runs", buildJsonArray { runRows.forEach { add(store.runDto(it)) } })
            put("pendingActions", buildJsonArray { pendingRows.forEach { add(store.actionDto(it)) } })
        }))
        put("preferences", preferences)
        put("memories", buildJsonArray {
            memories.forEach { memory ->
                add(buildJsonObject {
                    put("id", memory.str("id"))
                    put("content", memory.str("content"))
                    put("source", memory.str("source", "manual"))
                    put("createdAt", memory.str("createdAt"))
                    put("updatedAt", memory.str("updatedAt"))
                })
            }
        })
        put("connectors", buildJsonArray { connectors.forEach { add(connectorDto(it)) } })
        put("integrations", buildJsonObject { put("codeSandboxConfigured", false) })
    }
}

private fun connectorDto(row: JsonObject): JsonObject = buildJsonObject {
    put("id", row.str("id"))
    put("name", row.str("name"))
    put("description", row.str("description"))
    put("url", row.str("url"))
    put("category", row.str("category", "Custom"))
    put("hasToken", !row.strOrNull("tokenEncrypted").isNullOrBlank())
    putNullable("keyHint", row.strOrNull("keyHint"))
    put("enabled", row.bool("enabled", true))
    put("status", row.str("status", "untested"))
    if (row.arr("tools") != null) put("tools", row.arr("tools")!!) else put("tools", buildJsonArray { })
    putNullable("lastError", row.strOrNull("lastError"))
    putNullable("lastTestedAt", row.strOrNull("lastTestedAt"))
}

private fun io.ktor.server.routing.Route.apiRoutes(store: LocalStore, engine: LocalAgentEngine) {
    route("/api") {
        get("/health") {
            api(call) {
                store.ensureSeed()
                buildJsonObject { put("ok", true) }
            }
        }
        get("/bootstrap") {
            api(call) {
                buildBootstrap(store, engine, call.request.queryParameters["sessionId"])
            }
        }
        patch("/preferences") {
            api(call) {
                val preferences = store.updatePreferences(call.bodyObject())
                buildJsonObject { put("preferences", preferences) }
            }
        }
        post("/projects") {
            api(call) {
                val body = call.bodyObject()
                val name = bodyString(body, "name", 80)
                val description = body.str("description").take(600)
                val projectId = newId()
                val timestamp = nowIso()
                val slug = "$name-${projectId.take(6)}".lowercase().replace(Regex("[^a-z0-9]+"), "-").trim('-')
                store.put("project", projectId, buildJsonObject {
                    put("id", projectId)
                    put("name", name)
                    put("slug", slug)
                    put("rootPath", "/workspace/$slug")
                    put("description", description)
                    put("isPinned", false)
                    put("createdAt", timestamp)
                    put("updatedAt", timestamp)
                })
                seedLocalFile(store, projectId, "README.md", "# $name\n\n$description\n")
                val providerId = body.strOrNull("providerId") ?: store.list("provider").firstOrNull { it.bool("isActive") }?.str("id")
                engine.createSession(projectId, providerId)
                buildJsonObject { put("workspace", buildBootstrap(store, engine, null)) }
            }
        }
        patch("/projects") {
            api(call) {
                val body = call.bodyObject()
                val id = bodyString(body, "id", 80)
                val project = store.get("project", id) ?: throw IllegalArgumentException("Project not found.")
                val map = project.toMutableMap().apply {
                    if (body.containsKey("isPinned")) put("isPinned", JsonPrimitive(body.bool("isPinned")))
                    if (body.containsKey("name")) put("name", JsonPrimitive(bodyString(body, "name", 80)))
                    if (body.containsKey("description")) put("description", JsonPrimitive(body.str("description").take(600)))
                    put("updatedAt", JsonPrimitive(nowIso()))
                }
                store.put("project", id, JsonObject(map))
                buildJsonObject { put("workspace", buildBootstrap(store, engine, null)) }
            }
        }
        delete("/projects") {
            api(call) {
                val id = call.parameters["id"] ?: throw IllegalArgumentException("Project ID is required.")
                store.get("project", id) ?: throw IllegalArgumentException("Project not found.")
                store.list("session").filter { it.str("projectId") == id }.forEach { session ->
                    val sessionId = session.str("id")
                    store.list("message").filter { it.str("sessionId") == sessionId }.forEach { store.delete("message", it.str("id")) }
                    store.list("run").filter { it.str("sessionId") == sessionId }.forEach { store.delete("run", it.str("id")) }
                    store.list("toolAction").filter { it.str("sessionId") == sessionId }.forEach { store.delete("toolAction", it.str("id")) }
                    store.delete("session", sessionId)
                }
                store.list("file").filter { it.str("projectId") == id }.forEach { store.delete("file", it.str("id")) }
                store.delete("project", id)
                buildJsonObject { put("ok", true); put("workspace", buildBootstrap(store, engine, null)) }
            }
        }
        route("/sessions") {
            post {
                api(call) {
                    val body = call.bodyObject()
                    val projectId = body.strOrNull("projectId")?.trim().orEmpty()
                    if (projectId.isNotEmpty() && store.get("project", projectId) == null) {
                        throw IllegalArgumentException("Project not found.")
                    }
                    val session = engine.createSession(projectId, body.strOrNull("providerId")?.takeIf { it.isNotBlank() })
                    buildJsonObject {
                        put("sessionId", session.str("id"))
                        put("workspace", buildBootstrap(store, engine, session.str("id")))
                    }
                }
            }
            delete("/clear") {
                api(call) {
                    store.clearSessions()
                    buildJsonObject { put("workspace", buildBootstrap(store, engine, null)) }
                }
            }
            patch("/{id}") {
                api(call) {
                    val id = call.parameters["id"] ?: throw IllegalArgumentException("Session ID is required.")
                    val session = store.get("session", id) ?: throw IllegalArgumentException("Session not found.")
                    val body = call.bodyObject()
                    val map = session.toMutableMap()
                    if (body.containsKey("providerId")) {
                        val providerId = body.strOrNull("providerId")
                        val provider = providerId?.let { store.get("provider", it) }
                        map["providerId"] = provider?.let { JsonPrimitive(it.str("id")) } ?: JsonNull
                        map["model"] = JsonPrimitive(provider?.str("model").orEmpty())
                    }
                    if (body.containsKey("maxSteps")) map["maxSteps"] = JsonPrimitive(body.int("maxSteps", 8).coerceIn(1, 30))
                    if (body.containsKey("systemPrompt")) map["systemPrompt"] = JsonPrimitive(body.str("systemPrompt").take(20_000))
                    map["updatedAt"] = JsonPrimitive(nowIso())
                    store.put("session", id, JsonObject(map))
                    buildJsonObject { put("workspace", buildBootstrap(store, engine, id)) }
                }
            }
            delete("/{id}") {
                api(call) {
                    val id = call.parameters["id"] ?: throw IllegalArgumentException("Session ID is required.")
                    val sessions = store.list("session")
                    if (sessions.size > 1) {
                        store.delete("session", id)
                        store.list("message").filter { it.str("sessionId") == id }.forEach { store.delete("message", it.str("id")) }
                        store.list("run").filter { it.str("sessionId") == id }.forEach { store.delete("run", it.str("id")) }
                        store.list("toolAction").filter { it.str("sessionId") == id }.forEach { store.delete("toolAction", it.str("id")) }
                    }
                    buildJsonObject { put("workspace", buildBootstrap(store, engine, null)) }
                }
            }
        }
        route("/files") {
            post {
                api(call) {
                    val body = call.bodyObject()
                    val projectId = bodyString(body, "projectId", 80)
                    val path = safeLocalPath(bodyString(body, "path", 240))
                    val content = body.str("content")
                    val id = newId()
                    val timestamp = nowIso()
                    val file = buildJsonObject {
                        put("id", id); put("projectId", projectId); put("path", path); put("content", content)
                        put("createdAt", timestamp); put("updatedAt", timestamp)
                    }
                    store.put("file", id, file)
                    buildJsonObject {
                        put("file", store.fileDto(file))
                        put("workspace", buildBootstrap(store, engine, null))
                    }
                }
            }
            put {
                api(call) {
                    val body = call.bodyObject()
                    val fileId = bodyString(body, "fileId", 80)
                    if (!body.containsKey("content")) throw IllegalArgumentException("File content must be a string.")
                    val content = body.str("content")
                    if (content.length > 1_000_000) throw IllegalArgumentException("Keep virtual files under 1 MB.")
                    val current = store.get("file", fileId) ?: throw IllegalArgumentException("File not found.")
                    val expected = body.strOrNull("expectedUpdatedAt")
                    if (expected != null && current.str("updatedAt") != expected) {
                        throw IllegalArgumentException("This file changed after you opened it. Reload the latest version before saving.")
                    }
                    val map = current.toMutableMap().apply {
                        put("content", JsonPrimitive(content))
                        put("updatedAt", JsonPrimitive(nowIso()))
                    }
                    val updated = JsonObject(map)
                    store.put("file", fileId, updated)
                    buildJsonObject { put("file", store.fileDto(updated)) }
                }
            }
        }
        post("/checks") {
            api(call) {
                val body = call.bodyObject()
                val projectId = bodyString(body, "projectId", 80)
                val output = engine.runChecks(projectId, body.arr("paths"))
                buildJsonObject { put("output", output) }
            }
        }
        route("/providers") {
            post("/models") {
                api(call) {
                    val body = call.bodyObject()
                    val providerId = body.strOrNull("providerId")
                    val stored = providerId?.let { store.get("provider", it) }
                    if (providerId != null && stored == null) throw IllegalArgumentException("Provider not found.")
                    val apiKey = body.strOrNull("apiKey")?.takeIf { it.isNotBlank() } ?: SecretBox.decrypt(stored?.strOrNull("apiKeyEncrypted"))
                    val protocol = if ((body.strOrNull("protocol") ?: stored?.str("protocol")) == "anthropic") "anthropic" else "openai"
                    val baseUrl = (body.strOrNull("baseUrl") ?: stored?.str("baseUrl")).orEmpty()
                    if (baseUrl.isBlank()) throw IllegalArgumentException("Base URL is required to fetch models.")
                    val models = LocalProviderClient.fetchModels(protocol, baseUrl, apiKey)
                    buildJsonObject { put("models", buildJsonArray { models.forEach { add(JsonPrimitive(it)) } }) }
                }
            }
            post("/test") {
                api(call) {
                    val body = call.bodyObject()
                    val providerId = body.strOrNull("providerId")
                    val stored = providerId?.let { store.get("provider", it) }
                    if (providerId != null && stored == null) throw IllegalArgumentException("Provider not found.")
                    val apiKey = body.strOrNull("apiKey")?.takeIf { it.isNotBlank() } ?: SecretBox.decrypt(stored?.strOrNull("apiKeyEncrypted"))
                    val connection = LocalProviderConnection(
                        id = providerId.orEmpty(),
                        name = stored?.str("name").orEmpty(),
                        protocol = if ((body.strOrNull("protocol") ?: stored?.str("protocol")) == "anthropic") "anthropic" else "openai",
                        baseUrl = LocalProviderClient.validateBaseUrl(body.strOrNull("baseUrl") ?: (stored?.str("baseUrl") ?: "")),
                        model = (body.strOrNull("model") ?: stored?.str("model") ?: "").trim(),
                        apiKey = apiKey,
                        maxTokens = 32,
                        temperature = 0.0,
                    )
                    if (connection.model.isBlank()) throw IllegalArgumentException("Model is required.")
                    try {
                        val result = LocalProviderClient.testProvider(connection)
                        if (stored != null) {
                            val map = stored.toMutableMap().apply {
                                put("lastTestStatus", JsonPrimitive("connected"))
                                put("lastTestError", JsonNull)
                                put("lastTestedAt", JsonPrimitive(nowIso()))
                                put("updatedAt", JsonPrimitive(nowIso()))
                            }
                            store.put("provider", providerId!!, JsonObject(map))
                        }
                        JsonObject(buildJsonObject { put("ok", true) }.toMutableMap().apply { result.forEach { (key, value) -> put(key, value) } })
                    } catch (error: Exception) {
                        if (stored != null) {
                            val map = stored.toMutableMap().apply {
                                put("lastTestStatus", JsonPrimitive("failed"))
                                put("lastTestError", JsonPrimitive((error.message ?: "Connection failed").take(1200)))
                                put("lastTestedAt", JsonPrimitive(nowIso()))
                                put("updatedAt", JsonPrimitive(nowIso()))
                            }
                            store.put("provider", providerId!!, JsonObject(map))
                        }
                        throw error
                    }
                }
            }
            post {
                api(call) {
                    val body = call.bodyObject()
                    val name = bodyString(body, "name", 80)
                    val protocol = if (body.str("protocol") == "anthropic") "anthropic" else "openai"
                    val baseUrl = LocalProviderClient.validateBaseUrl(bodyString(body, "baseUrl", 500))
                    val requested = body.strList("models").map { it.trim() }.filter { it.isNotEmpty() }
                    if (requested.size > 20) throw IllegalArgumentException("Add at most 20 models per provider save.")
                    val modelList = if (requested.isNotEmpty()) requested.distinct() else listOf(bodyString(body, "model", 160))
                    if (modelList.any { it.length > 160 }) throw IllegalArgumentException("Model identifiers must be under 160 characters.")
                    val apiKey = body.str("apiKey").trim()
                    val encrypted = SecretBox.encrypt(apiKey)
                    val hint = secretHint(apiKey)
                    val existing = store.list("provider")
                    val hasActive = existing.any { it.bool("isActive") }
                    val timestamp = nowIso()
                    var first: JsonObject? = null
                    modelList.forEachIndexed { index, model ->
                        val id = newId()
                        val row = buildJsonObject {
                            put("id", id)
                            put("name", name)
                            put("protocol", protocol)
                            put("baseUrl", baseUrl)
                            put("model", model)
                            putNullable("apiKeyEncrypted", encrypted)
                            putNullable("keyHint", hint)
                            put("isActive", !hasActive && index == 0)
                            put("maxTokens", body.int("maxTokens", 4096).coerceIn(128, 64_000))
                            put("temperature", body.double("temperature", 0.2).coerceIn(0.0, 2.0))
                            put("lastTestStatus", JsonNull)
                            put("lastTestError", JsonNull)
                            put("lastTestedAt", JsonNull)
                            put("createdAt", timestamp)
                            put("updatedAt", timestamp)
                        }
                        store.put("provider", id, row)
                        if (first == null) first = row
                    }
                    buildJsonObject {
                        put("provider", store.providerDto(first!!))
                        put("workspace", buildBootstrap(store, engine, null))
                    }
                }
            }
            patch("/{id}") {
                api(call) {
                    val id = call.parameters["id"] ?: throw IllegalArgumentException("Provider ID is required.")
                    val current = store.get("provider", id) ?: throw IllegalArgumentException("Provider not found.")
                    val body = call.bodyObject()
                    val map = current.toMutableMap()
                    if (body.containsKey("name")) map["name"] = JsonPrimitive(bodyString(body, "name", 80))
                    if (body.containsKey("protocol")) map["protocol"] = JsonPrimitive(if (body.str("protocol") == "anthropic") "anthropic" else "openai")
                    if (body.containsKey("baseUrl")) map["baseUrl"] = JsonPrimitive(LocalProviderClient.validateBaseUrl(bodyString(body, "baseUrl", 500)))
                    if (body.containsKey("model")) map["model"] = JsonPrimitive(bodyString(body, "model", 160))
                    if (body.containsKey("maxTokens")) map["maxTokens"] = JsonPrimitive(body.int("maxTokens", 4096).coerceIn(128, 64_000))
                    if (body.containsKey("temperature")) map["temperature"] = JsonPrimitive(body.double("temperature", 0.2).coerceIn(0.0, 2.0))
                    if (body.containsKey("isActive")) map["isActive"] = JsonPrimitive(body.bool("isActive"))
                    val apiKey = body.str("apiKey").trim()
                    if (apiKey.isNotBlank()) {
                        map["apiKeyEncrypted"] = JsonPrimitive(SecretBox.encrypt(apiKey) ?: "")
                        map["keyHint"] = JsonPrimitive(secretHint(apiKey) ?: "")
                    }
                    map["updatedAt"] = JsonPrimitive(nowIso())
                    val updated = JsonObject(map)
                    if (body.containsKey("isActive") && body.bool("isActive")) {
                        store.list("provider").filter { it.str("id") != id }.forEach { other ->
                            val otherMap = other.toMutableMap().apply { put("isActive", JsonPrimitive(false)) }
                            store.put("provider", other.str("id"), JsonObject(otherMap))
                        }
                    }
                    store.put("provider", id, updated)
                    buildJsonObject {
                        put("provider", store.providerDto(updated))
                        put("workspace", buildBootstrap(store, engine, null))
                    }
                }
            }
            delete("/{id}") {
                api(call) {
                    val id = call.parameters["id"] ?: throw IllegalArgumentException("Provider ID is required.")
                    store.delete("provider", id)
                    store.list("session").filter { it.strOrNull("providerId") == id }.forEach { session ->
                        val map = session.toMutableMap().apply {
                            put("providerId", JsonNull); put("model", JsonPrimitive("")); put("updatedAt", JsonPrimitive(nowIso()))
                        }
                        store.put("session", session.str("id"), JsonObject(map))
                    }
                    buildJsonObject { put("workspace", buildBootstrap(store, engine, null)) }
                }
            }
        }
        post("/agent") {
            api(call) {
                val body = call.bodyObject()
                val sessionId = bodyString(body, "sessionId", 80)
                val prompt = bodyString(body, "prompt", 20_000)
                val run = engine.startRun(sessionId, prompt, body.arr("attachments"))
                buildJsonObject {
                    put("result", store.runDto(run))
                    put("workspace", buildBootstrap(store, engine, sessionId))
                }
            }
        }
        post("/agent/continue") {
            api(call) {
                val body = call.bodyObject()
                val runId = bodyString(body, "runId", 80)
                val sessionId = bodyString(body, "sessionId", 80)
                val decisions = body.obj("decisions") ?: throw IllegalArgumentException("A decision is required for every pending action.")
                val run = engine.resolveActions(runId, decisions)
                buildJsonObject {
                    put("result", store.runDto(run))
                    put("workspace", buildBootstrap(store, engine, sessionId))
                }
            }
        }
        get("/export") {
            try {
                val sessionId = call.request.queryParameters["sessionId"] ?: throw IllegalArgumentException("Session ID is required.")
                val format = if (call.request.queryParameters["format"] == "markdown") "markdown" else "json"
                val workspace = buildBootstrap(store, engine, sessionId)
                val session = workspace.obj("activeSession") ?: throw IllegalArgumentException("Session not found.")
                if (session.str("id") != sessionId) throw IllegalArgumentException("Session not found.")
                val project = workspace.arr("projects")?.map { it as JsonObject }?.firstOrNull { it.str("id") == session.str("projectId") }
                val safe = session.str("title").lowercase().replace(Regex("[^a-z0-9]+"), "-").trim('-').take(60).ifEmpty { "session" }
                if (format == "json") {
                    val payload = buildJsonObject {
                        put("exportedAt", nowIso())
                        put("project", project ?: JsonNull)
                        put("session", session)
                    }
                    call.response.header(HttpHeaders.ContentDisposition, "attachment; filename=\"$safe.json\"")
                    call.respondText(payload.toString(), ContentType.parse("application/json; charset=utf-8"))
                } else {
                    val lines = mutableListOf("# ${session.str("title")}", "", "Project: ${project?.str("name") ?: session.str("projectId")}", "Model: ${session.str("model").ifBlank { "Not selected" }}", "Exported: ${nowIso()}", "", "## Conversation", "")
                    (session.arr("messages") ?: buildJsonArray { }).forEach { element ->
                        val message = element as? JsonObject ?: return@forEach
                        if (message.str("role") == "tool") {
                            lines.add("### Tool: ${message.str("toolName", "unknown")}")
                            lines.add("```json")
                            lines.add((message.obj("toolInput") ?: buildJsonObject { }).toString())
                            lines.add("```")
                            lines.add("```text")
                            lines.add(message.str("toolOutput"))
                            lines.add("```")
                        } else {
                            lines.add("### ${if (message.str("role") == "user") "You" else "Claude"}")
                            lines.add(message.str("content"))
                            lines.add("")
                        }
                    }
                    call.response.header(HttpHeaders.ContentDisposition, "attachment; filename=\"$safe.md\"")
                    call.respondText(lines.joinToString("\n"), ContentType.parse("text/markdown; charset=utf-8"))
                }
            } catch (error: Throwable) {
                respondJson(call, errorJson(error), HttpStatusCode.BadRequest)
            }
        }
        get("/memories") {
            api(call) { buildJsonObject { put("memories", buildJsonArray { store.list("memory").forEach { add(it) } }) } }
        }
        post("/memories") {
            api(call) {
                val body = call.bodyObject()
                val content = bodyString(body, "content", 1200)
                val id = newId()
                val timestamp = nowIso()
                val row = buildJsonObject {
                    put("id", id); put("content", content); put("source", "manual")
                    put("createdAt", timestamp); put("updatedAt", timestamp)
                }
                store.put("memory", id, row)
                buildJsonObject { put("memory", row) }
            }
        }
        patch("/memories") {
            api(call) {
                val body = call.bodyObject()
                val id = bodyString(body, "id", 80)
                val current = store.get("memory", id) ?: throw IllegalArgumentException("Memory not found.")
                val map = current.toMutableMap().apply {
                    put("content", JsonPrimitive(bodyString(body, "content", 1200)))
                    put("updatedAt", JsonPrimitive(nowIso()))
                }
                store.put("memory", id, JsonObject(map))
                buildJsonObject { put("memory", JsonObject(map)) }
            }
        }
        delete("/memories") {
            api(call) {
                val id = call.request.queryParameters["id"] ?: throw IllegalArgumentException("Memory ID is required.")
                store.delete("memory", id)
                buildJsonObject { put("ok", true) }
            }
        }
        post("/memories/generate") {
            api(call) { buildJsonObject { put("saved", 0) } }
        }
        route("/connectors") {
            post("/test") {
                api(call) { throw IllegalArgumentException("Remote MCP connectors are not available in the local embedded server yet.") }
            }
            post {
                api(call) {
                    val body = call.bodyObject()
                    val id = newId()
                    val timestamp = nowIso()
                    val row = buildJsonObject {
                        put("id", id)
                        put("name", bodyString(body, "name", 120))
                        put("description", body.str("description").take(600))
                        put("url", bodyString(body, "url", 500))
                        put("category", body.str("category", "Custom"))
                        put("tokenEncrypted", body.strOrNull("token")?.takeIf { it.isNotBlank() }?.let { JsonPrimitive(SecretBox.encrypt(it) ?: "") } ?: JsonNull)
                        put("keyHint", body.strOrNull("token")?.takeIf { it.isNotBlank() }?.let { JsonPrimitive(secretHint(it) ?: "") } ?: JsonNull)
                        put("enabled", true)
                        put("status", "untested")
                        put("tools", buildJsonArray { })
                        put("lastError", JsonNull)
                        put("lastTestedAt", JsonNull)
                        put("createdAt", timestamp)
                        put("updatedAt", timestamp)
                    }
                    store.put("connector", id, row)
                    buildJsonObject { put("connector", connectorDto(row)) }
                }
            }
            patch {
                api(call) {
                    val body = call.bodyObject()
                    val id = bodyString(body, "id", 80)
                    val current = store.get("connector", id) ?: throw IllegalArgumentException("Connector not found.")
                    val map = current.toMutableMap().apply {
                        if (body.containsKey("enabled")) put("enabled", JsonPrimitive(body.bool("enabled")))
                        if (body.containsKey("name")) put("name", JsonPrimitive(body.str("name")))
                        if (body.containsKey("url")) put("url", JsonPrimitive(body.str("url")))
                        put("updatedAt", JsonPrimitive(nowIso()))
                    }
                    store.put("connector", id, JsonObject(map))
                    buildJsonObject { put("connector", connectorDto(JsonObject(map))) }
                }
            }
            delete {
                api(call) {
                    val id = call.request.queryParameters["id"] ?: throw IllegalArgumentException("Connector ID is required.")
                    store.delete("connector", id)
                    buildJsonObject { put("ok", true) }
                }
            }
        }
    }
}

private fun safeLocalPath(value: String): String {
    val path = value.trim().replace('\\', '/').removePrefix("./")
    if (path.isEmpty() || path.startsWith("/") || path.split('/').contains("..") || path.contains('\u0000')) {
        throw IllegalArgumentException("File paths must stay inside the project root.")
    }
    if (path.length > 240) throw IllegalArgumentException("File path is too long.")
    return path
}

private suspend fun seedLocalFile(store: LocalStore, projectId: String, path: String, content: String) {
    val id = newId()
    val timestamp = nowIso()
    store.put("file", id, buildJsonObject {
        put("id", id); put("projectId", projectId); put("path", path); put("content", content)
        put("createdAt", timestamp); put("updatedAt", timestamp)
    })
}

private fun io.ktor.server.routing.Route.staticRoutes(assets: android.content.res.AssetManager) {
    get("/{path...}") {
        val raw = call.parameters.getAll("path")?.joinToString("/").orEmpty()
        var target = raw.ifBlank { "index.html" }
        if (target.endsWith("/")) target += "index.html"
        if (target == "workspace" || target == "workspace/index.html") target = "workspace/index.html"
        val mime = when (target.substringAfterLast('.', "").lowercase()) {
            "html" -> "text/html; charset=utf-8"
            "js" -> "application/javascript; charset=utf-8"
            "css" -> "text/css; charset=utf-8"
            "json", "webmanifest" -> "application/json; charset=utf-8"
            "svg" -> "image/svg+xml"
            "png" -> "image/png"
            "jpg", "jpeg" -> "image/jpeg"
            "ico" -> "image/x-icon"
            "txt", "md" -> "text/plain; charset=utf-8"
            "wasm" -> "application/wasm"
            else -> "application/octet-stream"
        }
        try {
            val bytes = assets.open("public/$target").use { it.readBytes() }
            call.response.header(HttpHeaders.CacheControl, "no-cache")
            call.respondBytes(bytes, ContentType.parse(mime), HttpStatusCode.OK)
        } catch (_: Exception) {
            if (!target.contains('.')) {
                try {
                    val bytes = assets.open("public/workspace/index.html").use { it.readBytes() }
                    call.respondBytes(bytes, ContentType.Text.Html, HttpStatusCode.OK)
                } catch (_: Exception) {
                    call.respondText("Pocket Code local assets are missing. Run npm run build:static and npx cap sync android.", ContentType.Text.Plain, HttpStatusCode.NotFound)
                }
            } else {
                call.respondText("Not found", ContentType.Text.Plain, HttpStatusCode.NotFound)
            }
        }
    }
}
