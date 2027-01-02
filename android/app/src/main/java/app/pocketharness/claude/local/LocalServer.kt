package app.pocketharness.claude.local

import android.content.Context
import app.pocketharness.claude.BuildConfig
  import app.pocketharness.claude.backup.BackupRuntime
import java.net.URI
import java.net.URLEncoder
import java.security.MessageDigest
import java.security.SecureRandom
import java.util.Base64
import java.util.concurrent.TimeUnit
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
import kotlinx.serialization.json.Json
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
import okhttp3.FormBody
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody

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
    if (text.length > 2_000_000) throw IllegalArgumentException("That request body is too large.")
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
        // No sessions yet: first project's session, or a project-less
        // standalone chat session (projectId = null) when there are no
        // projects — chat must work with no project at all.
        val created = engine.createSession(projectRows.firstOrNull()?.str("id"), providers.firstOrNull { it.bool("isActive") }?.str("id"))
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
        put("integrations", buildJsonObject {
            put("codeSandboxConfigured", BuildConfig.CSB_API_KEY.isNotBlank() || preferences.str("codeSandboxApiKey").isNotBlank())
            put("exaConfigured", preferences.str("exaApiKey").isNotBlank())
            put("searchApisConfigured", listOf("braveApiKey", "tavilyApiKey", "serperApiKey", "firecrawlApiKey", "serpapiApiKey", "openWeatherApiKey", "giphyApiKey", "unsplashApiKey").any { preferences.str(it).isNotBlank() } || preferences.str("firecrawlBaseUrl").isNotBlank())
            put("voiceToolsConfigured", listOf("elevenLabsApiKey", "cartesiaApiKey").any { preferences.str(it).isNotBlank() })
            put("sqlConfigured", preferences.str("sqlConnectionString").isNotBlank())
            put("searxngConfigured", preferences.str("searxngUrl").isNotBlank())
        })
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

// Curated connector directory, mirroring `src/lib/connector-catalog.ts`.
// Entries without a remote MCP `url` still render in Browse; connecting one
// asks for a custom endpoint or OAuth bridge in the UI.
private val CONNECTOR_CATALOG: List<JsonObject> = listOf(
    catalogEntry("gmail", "Gmail", "M", "#ea4335", "Communication", "Draft replies, summarize threads, and search your inbox.", "Google OAuth or a trusted MCP bridge", "https://developers.google.com/gmail/api", interactive = false, oauthSupported = true),
    catalogEntry("calendar", "Google Calendar", "31", "#4285f4", "Productivity", "Review schedules, coordinate meetings, and inspect upcoming events.", "Google OAuth or a trusted MCP bridge", "https://developers.google.com/calendar/api", interactive = false, oauthSupported = true),
    catalogEntry("drive", "Google Drive", "D", "#f4b400", "Files & storage", "Search and read workspace documents through an authorized MCP service.", "Google OAuth or a trusted MCP bridge", "https://developers.google.com/drive/api", interactive = false, oauthSupported = true),
    catalogEntry("sheets", "Google Sheets", "S", "#0f9d58", "Data & analysis", "Read, analyze, and update spreadsheet data with explicit tool calls.", "Google OAuth or a trusted MCP bridge", "https://developers.google.com/sheets/api", interactive = false, oauthSupported = true),
    catalogEntry("notion", "Notion", "N", "#171717", "Productivity", "Search pages and databases, retrieve blocks, and manage workspace content.", "Notion integration token and MCP endpoint", "https://developers.notion.com/docs/mcp", interactive = true, oauthSupported = true, url = "https://mcp.notion.com/mcp"),
    catalogEntry("slack", "Slack", "#", "#4a154b", "Communication", "Search conversations and work with channels through approved remote tools.", "Slack app credentials and MCP endpoint", "https://api.slack.com/mcp", interactive = true, oauthSupported = true, url = "https://mcp.slack.com/mcp"),
    catalogEntry("github", "GitHub", "GH", "#24292f", "Developer tools", "Inspect repositories, issues, pull requests, and Actions using GitHub MCP.", "GitHub token or OAuth via the official MCP server", "https://github.com/github/github-mcp-server", interactive = true, oauthSupported = true, url = "https://api.githubcopilot.com/mcp/"),
    catalogEntry("linear", "Linear", "L", "#5e6ad2", "Developer tools", "Find issues, projects, cycles, and team workflow context.", "Linear OAuth or personal API key", "https://linear.app/docs/mcp", interactive = true, oauthSupported = true, url = "https://mcp.linear.app/mcp"),
    catalogEntry("sentry", "Sentry", "S", "#362d59", "Developer tools", "Investigate issues, stack traces, releases, and project health.", "Sentry authentication token", "https://docs.sentry.io/product/sentry-mcp/", interactive = true, oauthSupported = true, url = "https://mcp.sentry.dev/mcp"),
    catalogEntry("figma", "Figma", "F", "#f24e1e", "Design", "Read design context and generate implementation-ready structure.", "Figma access token and supported MCP server", "https://developers.figma.com/docs/figma-mcp-server/", interactive = true, oauthSupported = true, url = "https://mcp.figma.com/mcp"),
    catalogEntry("canva", "Canva", "C", "#00c4cc", "Design", "Search and export designs through Canva's authorized integration.", "Canva OAuth", "https://www.canva.dev/docs/connect/", interactive = true, oauthSupported = true),
    catalogEntry("stripe", "Stripe", "S", "#635bff", "Commerce & shopping", "Inspect customers, products, invoices, and payment integration state.", "Restricted Stripe API key", "https://docs.stripe.com/mcp", interactive = true, oauthSupported = true, url = "https://mcp.stripe.com/mcp"),
    catalogEntry("cloudflare", "Cloudflare", "CF", "#f6821f", "Infrastructure", "Inspect Workers, DNS, observability, and account configuration.", "Cloudflare API token", "https://github.com/cloudflare/mcp-server-cloudflare", interactive = true, oauthSupported = true),
    catalogEntry("postgres", "PostgreSQL", "PG", "#336791", "Data & analysis", "Inspect schemas and run explicitly approved database tools on a separate MCP server.", "A separately secured PostgreSQL MCP deployment", "https://github.com/modelcontextprotocol/servers", interactive = false, oauthSupported = false),
)

private fun catalogEntry(
    id: String,
    name: String,
    mark: String,
    color: String,
    category: String,
    description: String,
    auth: String,
    docs: String,
    interactive: Boolean,
    oauthSupported: Boolean,
    url: String? = null,
): JsonObject = buildJsonObject {
    put("id", id)
    put("name", name)
    put("mark", mark)
    put("color", color)
    put("category", category)
    put("description", description)
    put("auth", auth)
    put("docs", docs)
    put("interactive", interactive)
    put("oauthSupported", oauthSupported)
    if (url != null) put("url", url)
    put("source", "official")
}

private const val DEFAULT_OAUTH_REDIRECT_URI = "http://127.0.0.1:53682/oauth/callback"

private val oauthHttpClient: OkHttpClient by lazy {
    OkHttpClient.Builder()
        .connectTimeout(12, TimeUnit.SECONDS)
        .readTimeout(20, TimeUnit.SECONDS)
        .build()
}

private data class DiscoveredAuth(
    val issuer: String,
    val authorizationEndpoint: String,
    val tokenEndpoint: String,
    val registrationEndpoint: String?,
    val scopesSupported: List<String>,
)

private fun isLoopbackOrEmulatorHost(host: String): Boolean {
    val lowered = host.lowercase()
    return lowered == "localhost" || lowered == "127.0.0.1" || lowered == "::1" || lowered == "10.0.2.2"
}

private fun isPrivateIpv4(host: String): Boolean {
    val parts = host.split(".")
    if (parts.size != 4 || parts.any { it.toIntOrNull() == null }) return false
    val first = parts[0].toInt()
    val second = parts[1].toInt()
    return first == 10 ||
        first == 127 ||
        first == 0 ||
        (first == 172 && second in 16..31) ||
        (first == 192 && second == 168) ||
        (first == 169 && second == 254)
}

private fun validateOAuthEndpoint(raw: String, label: String = "MCP endpoint"): String {
    val value = raw.trim()
    val uri = try {
        URI(value)
    } catch (_: Exception) {
        throw IllegalArgumentException("$label must be a valid URL.")
    }
    val scheme = uri.scheme?.lowercase().orEmpty()
    val host = uri.host ?: throw IllegalArgumentException("$label must be a valid URL.")
    if (uri.userInfo != null) throw IllegalArgumentException("$label must not include credentials.")
    val loopback = isLoopbackOrEmulatorHost(host)
    if (scheme == "http") {
        if (!loopback) throw IllegalArgumentException("$label must use HTTPS.")
    } else if (scheme != "https") {
        throw IllegalArgumentException("$label must use HTTPS.")
    }
    if (!loopback && isPrivateIpv4(host)) {
        throw IllegalArgumentException("$label points at a private network address, which is not allowed.")
    }
    if (host.lowercase().endsWith(".local") || !host.contains(".") && !loopback) {
        throw IllegalArgumentException("$label must be a public host name.")
    }
    return uri.toString()
}

private fun queryParam(rawUrl: String, name: String): String? {
    val query = rawUrl.substringAfter("?", "").substringBefore("#")
    if (query.isEmpty()) return null
    for (pair in query.split("&")) {
        val key = pair.substringBefore("=")
        val value = pair.substringAfter("=", "")
        if (java.net.URLDecoder.decode(key, "UTF-8") == name) {
            return java.net.URLDecoder.decode(value, "UTF-8").takeIf { it.isNotEmpty() }
        }
    }
    return null
}

private fun fetchOAuthJson(url: String): JsonObject {
    val request = Request.Builder()
        .url(url)
        .header("accept", "application/json")
        .get()
        .build()
    val response = oauthHttpClient.newCall(request).execute()
    response.use { resp ->
        val text = resp.body?.string().orEmpty()
        if (!resp.isSuccessful) throw IllegalStateException("OAuth discovery request failed with HTTP ${resp.code}.")
        return parseJsonObject(text.take(200_000))
    }
}

private fun postOAuthJson(url: String, body: JsonObject): JsonObject {
    val request = Request.Builder()
        .url(url)
        .header("accept", "application/json")
        .post(body.toString().toRequestBody("application/json; charset=utf-8".toMediaType()))
        .build()
    val response = oauthHttpClient.newCall(request).execute()
    response.use { resp ->
        val text = resp.body?.string().orEmpty()
        if (!resp.isSuccessful) throw IllegalStateException("OAuth request failed with HTTP ${resp.code}: ${text.take(300)}")
        return parseJsonObject(text.take(200_000))
    }
}

private fun discoverAuthorizationServer(endpoint: String): DiscoveredAuth {
    val uri = URI(endpoint)
    val origin = "${uri.scheme}://${uri.authority}"
    var issuer: String? = null
    var scopes: List<String>? = null
    try {
        val prm = fetchOAuthJson("$origin/.well-known/oauth-protected-resource")
        issuer = (prm.arr("authorization_servers")?.firstOrNull() as? JsonPrimitive)?.contentOrNull?.takeIf { it.isNotBlank() }
        scopes = (prm.arr("scopes_supported") ?: buildJsonArray { }).mapNotNull { (it as? JsonPrimitive)?.contentOrNull }
    } catch (_: Exception) {
        // Fall through to issuer = endpoint origin.
    }
    val resolvedIssuer = issuer ?: origin
    val base = resolvedIssuer.trimEnd('/')
    for (candidate in listOf("$base/.well-known/openid-configuration", "$base/.well-known/oauth-authorization-server")) {
        try {
            val meta = fetchOAuthJson(candidate)
            val authorizationEndpoint = meta.strOrNull("authorization_endpoint")?.takeIf { it.isNotBlank() } ?: continue
            val tokenEndpoint = meta.strOrNull("token_endpoint")?.takeIf { it.isNotBlank() } ?: continue
            return DiscoveredAuth(
                issuer = resolvedIssuer,
                authorizationEndpoint = validateOAuthEndpoint(authorizationEndpoint, "Authorization endpoint"),
                tokenEndpoint = validateOAuthEndpoint(tokenEndpoint, "Token endpoint"),
                registrationEndpoint = meta.strOrNull("registration_endpoint")?.takeIf { it.isNotBlank() }
                    ?.let { validateOAuthEndpoint(it, "Registration endpoint") },
                scopesSupported = scopes ?: (meta.arr("scopes_supported") ?: buildJsonArray { }).mapNotNull { (it as? JsonPrimitive)?.contentOrNull },
            )
        } catch (_: Exception) {
            // Try the next discovery document.
        }
    }
    throw IllegalArgumentException("This endpoint does not publish OAuth discovery metadata (.well-known). Connect it with a bearer token instead (custom connector).")
}

private fun randomBase64Url(byteCount: Int): String {
    val bytes = ByteArray(byteCount)
    SecureRandom().nextBytes(bytes)
    return Base64.getUrlEncoder().withoutPadding().encodeToString(bytes)
}

private fun pkceChallenge(verifier: String): String {
    val digest = MessageDigest.getInstance("SHA-256").digest(verifier.toByteArray(Charsets.US_ASCII))
    return Base64.getUrlEncoder().withoutPadding().encodeToString(digest)
}

private fun urlEncode(value: String): String = URLEncoder.encode(value, Charsets.UTF_8.name())

private fun oauthStart(body: JsonObject): JsonObject {
    val endpoint = validateOAuthEndpoint(bodyString(body, "endpoint", 500))
    val redirectUri = body.strOrNull("redirectUri")?.trim()?.takeIf { it.isNotBlank() } ?: DEFAULT_OAUTH_REDIRECT_URI
    val redirectScheme = try { URI(redirectUri).scheme?.lowercase() } catch (_: Exception) { null }
    if (redirectScheme != "http" && redirectScheme != "https") {
        throw IllegalArgumentException("OAuth redirect URI must use HTTP or HTTPS.")
    }
    val auth = discoverAuthorizationServer(endpoint)
    val suppliedClientId = body.strOrNull("clientId")?.trim()?.takeIf { it.isNotBlank() }
    val clientId = suppliedClientId ?: run {
        val registrationEndpoint = auth.registrationEndpoint
            ?: throw IllegalArgumentException("This authorization server requires a pre-registered OAuth client. Connect with a bearer token instead (custom connector).")
        val registered = postOAuthJson(
            registrationEndpoint,
            buildJsonObject {
                put("client_name", "PocketCode")
                put("redirect_uris", buildJsonArray { add(JsonPrimitive(redirectUri)) })
                put("grant_types", buildJsonArray { add(JsonPrimitive("authorization_code")); add(JsonPrimitive("refresh_token")) })
                put("response_types", buildJsonArray { add(JsonPrimitive("code")) })
                put("token_endpoint_auth_method", "none")
            },
        )
        registered.strOrNull("client_id")?.takeIf { it.isNotBlank() }
            ?: throw IllegalArgumentException("OAuth client registration did not return a client_id.")
    }
    val verifier = randomBase64Url(32)
    val state = randomBase64Url(16)
    val params = mutableListOf(
        "client_id" to clientId,
        "response_type" to "code",
        "redirect_uri" to redirectUri,
        "code_challenge" to pkceChallenge(verifier),
        "code_challenge_method" to "S256",
        "state" to state,
    )
    if (auth.scopesSupported.isNotEmpty()) params.add("scope" to auth.scopesSupported.joinToString(" "))
    val authorizationUrl = auth.authorizationEndpoint +
        (if (auth.authorizationEndpoint.contains("?")) "&" else "?") +
        params.joinToString("&") { (key, value) -> "${urlEncode(key)}=${urlEncode(value)}" }
    return buildJsonObject {
        put("authorizationUrl", authorizationUrl)
        put("codeVerifier", verifier)
        put("state", state)
        put("clientId", clientId)
        put("tokenEndpoint", auth.tokenEndpoint)
        put("issuer", auth.issuer)
        put("redirectUri", redirectUri)
        put("endpoint", endpoint)
    }
}

private suspend fun oauthComplete(store: LocalStore, body: JsonObject): JsonObject {
    val tokenEndpoint = validateOAuthEndpoint(bodyString(body, "tokenEndpoint", 500), "Token endpoint")
    val endpoint = validateOAuthEndpoint(bodyString(body, "endpoint", 500))
    val callbackUrl = body.strOrNull("callbackUrl") ?: body.strOrNull("url") ?: ""
    val code = body.strOrNull("code")?.trim()?.takeIf { it.isNotBlank() }
        ?: queryParam(callbackUrl, "code")
        ?: throw IllegalArgumentException("Authorization code is required.")
    val codeVerifier = bodyString(body, "codeVerifier", 200)
    val clientId = bodyString(body, "clientId", 500)
    val redirectUri = body.strOrNull("redirectUri")?.trim()?.takeIf { it.isNotBlank() } ?: DEFAULT_OAUTH_REDIRECT_URI
    val form = FormBody.Builder()
        .add("grant_type", "authorization_code")
        .add("code", code)
        .add("code_verifier", codeVerifier)
        .add("client_id", clientId)
        .add("redirect_uri", redirectUri)
        .build()
    val request = Request.Builder()
        .url(tokenEndpoint)
        .header("accept", "application/json")
        .post(form)
        .build()
    var accessToken: String? = null
    oauthHttpClient.newCall(request).execute().use { resp ->
        val text = resp.body?.string().orEmpty()
        val payload = try {
            parseJsonObject(text.take(200_000))
        } catch (_: Exception) {
            throw IllegalStateException("OAuth token endpoint returned HTTP ${resp.code} without JSON.")
        }
        val oauthError = payload.strOrNull("error")
        if (!resp.isSuccessful || !oauthError.isNullOrBlank()) {
            val detail = payload.strOrNull("error_description") ?: oauthError ?: "HTTP ${resp.code}"
            throw IllegalStateException("OAuth token exchange failed: $detail".take(600))
        }
        accessToken = payload.strOrNull("access_token")?.takeIf { it.isNotBlank() }
            ?: throw IllegalStateException("OAuth token response did not include an access_token.")
    }
    val token = accessToken ?: throw IllegalStateException("OAuth token response did not include an access_token.")
    val id = newId()
    val timestamp = nowIso()
    val row = buildJsonObject {
        put("id", id)
        put("name", bodyString(body, "name", 80))
        put("description", body.str("description").take(500).ifBlank { "OAuth-connected remote MCP connector" })
        put("url", endpoint)
        put("category", body.str("category", "Custom").take(60).ifBlank { "Custom" })
        put("tokenEncrypted", JsonPrimitive(SecretBox.encrypt(token) ?: ""))
        put("keyHint", JsonPrimitive(secretHint(token) ?: ""))
        put("enabled", true)
        put("status", "untested")
        put("tools", buildJsonArray { })
        put("lastError", JsonNull)
        put("lastTestedAt", JsonNull)
        put("createdAt", timestamp)
        put("updatedAt", timestamp)
    }
    store.put("connector", id, row)
    return buildJsonObject { put("connector", connectorDto(row)) }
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
                    val projectId = body.strOrNull("projectId")?.takeIf { it.isNotBlank() }
                    val session = engine.createSession(projectId, body.strOrNull("providerId"))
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
            post("/{id}/revert") {
                api(call) {
                    val id = call.parameters["id"] ?: throw IllegalArgumentException("Session ID is required.")
                    val session = store.get("session", id) ?: throw IllegalArgumentException("Session not found.")
                    val activeRun = store.list("run").firstOrNull {
                        it.str("sessionId") == id && (it.str("status") == "running" || it.str("status") == "awaiting_approval")
                    }
                    if (session.str("status", "idle") == "running" || activeRun != null) {
                        throw IllegalArgumentException("Stop the current run before reverting this conversation.")
                    }
                    val body = call.bodyObject()
                    val messageId = body.strOrNull("messageId")?.takeIf { it.isNotBlank() }
                        ?: throw IllegalArgumentException("messageId is required.")
                    val messages = store.list("message").filter { it.str("sessionId") == id }
                    val target = messages.firstOrNull { it.str("id") == messageId }
                        ?: throw IllegalArgumentException("Message not found.")
                    val targetSequence = target.int("sequence", 0)
                    val doomed = messages.filter { it.int("sequence", 0) >= targetSequence }
                    val doomedMessageIds = doomed.map { it.str("id") }.toSet()
                    val doomedRunIds = doomed.mapNotNull { it.strOrNull("runId") }.filter { it.isNotBlank() }.toSet()
                    store.list("toolAction")
                        .filter {
                            it.str("sessionId") == id &&
                                (it.strOrNull("messageId") in doomedMessageIds || it.strOrNull("runId") in doomedRunIds)
                        }
                        .forEach { store.delete("toolAction", it.str("id")) }
                    doomed.forEach { store.delete("message", it.str("id")) }
                    store.list("run")
                        .filter { it.str("sessionId") == id && it.str("id") in doomedRunIds }
                        .forEach { store.delete("run", it.str("id")) }
                    val updated = session.toMutableMap()
                    updated["status"] = JsonPrimitive("idle")
                    updated["updatedAt"] = JsonPrimitive(nowIso())
                    store.put("session", id, JsonObject(updated))
                    buildJsonObject { put("ok", true); put("workspace", buildBootstrap(store, engine, id)) }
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
        route("/images") {
            post("/generate") {
                api(call) {
                    val body = call.bodyObject()
                    val sessionId = body.strOrNull("sessionId")?.takeIf { it.isNotBlank() }
                        ?: throw IllegalArgumentException("sessionId is required.")
                    val prompt = body.strOrNull("prompt")?.trim().orEmpty()
                    if (prompt.isEmpty()) throw IllegalArgumentException("prompt is required.")
                    if (prompt.length > 2000) throw IllegalArgumentException("prompt is too long (max 2000 characters).")
                    val message = engine.generateImageMessage(
                        sessionId = sessionId,
                        promptRaw = prompt,
                        modelRaw = body.strOrNull("model"),
                        sizeRaw = body.strOrNull("size"),
                    )
                    buildJsonObject { put("message", message) }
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
                    if (content.length > 1_000_000) throw IllegalArgumentException("Keep virtual files under 1 MB.")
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
                val run = engine.startRun(sessionId, prompt, body.arr("attachments"), body.str("mode", "direct"))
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
                val run = engine.resolveActions(runId, decisions, sessionId)
                buildJsonObject {
                    put("result", store.runDto(run))
                    put("workspace", buildBootstrap(store, engine, sessionId))
                }
            }
        }
        post("/agent/stop") {
            api(call) {
                val body = call.bodyObject()
                val sessionId = bodyString(body, "sessionId", 80)
                val stopped = engine.stopSessionRuns(sessionId)
                buildJsonObject {
                    put("cancelled", buildJsonArray { stopped.forEach { add(store.runDto(it)) } })
                    put("workspace", buildBootstrap(store, engine, sessionId))
                }
            }
        }
        post("/agent/retry") {
            api(call) {
                val body = call.bodyObject()
                val runId = bodyString(body, "runId", 80)
                val sessionId = bodyString(body, "sessionId", 80)
                val run = engine.retryRun(runId, sessionId)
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
            api(call) {
                val body = call.bodyObject()
                val sessionId = bodyString(body, "sessionId", 80)
                val session = store.get("session", sessionId) ?: throw IllegalArgumentException("Session not found.")
                val providerId = session.strOrNull("providerId") ?: throw IllegalArgumentException("Connect a provider to generate memory.")
                val provider = store.get("provider", providerId) ?: throw IllegalArgumentException("Provider not found.")
                val usable = store.list("message")
                    .filter { it.str("sessionId") == sessionId }
                    .sortedBy { it.int("sequence") }
                    .takeLast(40)
                    .filter { it.str("role") != "tool" }
                    .joinToString("\n\n") { "${it.str("role")}: ${it.str("content")}" }
                    .take(40_000)
                if (usable.isBlank()) throw IllegalArgumentException("This session has no conversation to summarize.")
                val sensitive = store.preferences().bool("sensitiveMemory", false)
                val systemPrompt = "Extract durable user preferences and project facts for future coding sessions. Return ONLY a JSON array of 0-5 concise strings. Do not include secrets, access tokens, transient task details, or assumptions. " +
                    (if (sensitive) {
                        "The user explicitly permits sensitive topics when they are durable and relevant."
                    } else {
                        "Exclude health, religion, political views, and other sensitive personal topics."
                    }) +
                    " If nothing is durable, return []."
                val reply = LocalProviderClient.callProvider(
                    connection = store.connection(provider),
                    system = systemPrompt,
                    messages = buildJsonArray {
                        add(buildJsonObject { put("role", "user"); put("content", usable) })
                    },
                    maxTokens = 900,
                    temperature = 0.0,
                )
                val cleaned = reply.text.trim()
                    .removePrefix("```json")
                    .removePrefix("```")
                    .removeSuffix("```")
                    .trim()
                val parsed = try {
                    Json.parseToJsonElement(cleaned)
                } catch (_: Exception) {
                    throw IllegalArgumentException("The model did not return a valid memory array. No memories were saved.")
                }
                val items = (parsed as? JsonArray)?.mapNotNull { element ->
                    (element as? JsonPrimitive)?.contentOrNull?.trim()?.takeIf { it.length > 2 }
                }?.take(5)?.map { it.take(1200) }
                    ?: throw IllegalArgumentException("The model did not return a memory array.")
                val timestamp = nowIso()
                items.forEach { content ->
                    val id = newId()
                    store.put("memory", id, buildJsonObject {
                        put("id", id)
                        put("content", content)
                        put("source", "session:$sessionId")
                        put("createdAt", timestamp)
                        put("updatedAt", timestamp)
                    })
                }
                buildJsonObject {
                    put("saved", items.size)
                    put("memories", buildJsonArray { store.list("memory").sortedBy { it.str("createdAt") }.forEach { add(it) } })
                }
            }
        }
        route("/connectors") {
            get("/catalog") {
                api(call) {
                    buildJsonObject {
                        put("connectors", buildJsonArray { CONNECTOR_CATALOG.forEach { add(it) } })
                        put("registryOk", false)
                        put("registryError", JsonNull)
                        put("fetchedAt", nowIso())
                    }
                }
            }
            post("/oauth") {
                api(call) {
                    val body = call.bodyObject()
                    when (bodyString(body, "action", 20)) {
                        "start" -> oauthStart(body)
                        "complete" -> oauthComplete(store, body)
                        else -> throw IllegalArgumentException("Unknown OAuth action.")
                    }
                }
            }
            post("/test") {
                val body = try { call.bodyObject() } catch (error: Throwable) {
                    respondJson(call, errorJson(error), HttpStatusCode.BadRequest)
                    return@post
                }
                val id = body.strOrNull("id")?.trim().orEmpty()
                if (id.isEmpty()) {
                    respondJson(call, buildJsonObject { put("error", "Connector ID is required.") }, HttpStatusCode.BadRequest)
                    return@post
                }
                val row = store.get("connector", id)
                if (row == null) {
                    respondJson(call, buildJsonObject { put("error", "Connector not found.") }, HttpStatusCode.BadRequest)
                    return@post
                }
                val credential = SecretBox.decrypt(row.strOrNull("tokenEncrypted"))
                try {
                    val discovery = LocalConnectors.discover(
                        endpoint = row.str("url"),
                        token = credential.ifBlank { null },
                    )
                    val timestamp = nowIso()
                    val map = row.toMutableMap().apply {
                        put("status", JsonPrimitive("connected"))
                        put("tools", buildJsonArray { discovery.tools.forEach { add(it) } })
                        put("lastError", JsonNull)
                        put("lastTestedAt", JsonPrimitive(timestamp))
                        put("updatedAt", JsonPrimitive(timestamp))
                    }
                    val updated = JsonObject(map)
                    store.put("connector", id, updated)
                    respondJson(call, buildJsonObject {
                        put("connector", connectorDto(updated))
                        put("serverInfo", discovery.serverInfo ?: JsonNull)
                    })
                } catch (error: Throwable) {
                    val rawMessage = error.message ?: "Discovery failed"
                    val message = if (credential.isNotBlank()) rawMessage.replace(credential, "[redacted]") else rawMessage
                    val timestamp = nowIso()
                    val map = row.toMutableMap().apply {
                        put("status", JsonPrimitive("failed"))
                        put("lastError", JsonPrimitive(message.take(1200)))
                        put("lastTestedAt", JsonPrimitive(timestamp))
                        put("updatedAt", JsonPrimitive(timestamp))
                    }
                    val updated = JsonObject(map)
                    store.put("connector", id, updated)
                    respondJson(call, buildJsonObject {
                        put("error", message)
                        put("connector", connectorDto(updated))
                    }, HttpStatusCode.BadRequest)
                }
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
        if (target == "api" || target.startsWith("api/")) {
            respondJson(call, buildJsonObject { put("error", "Not found") }, HttpStatusCode.NotFound)
            return@get
        }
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
