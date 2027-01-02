package app.pocketharness.claude.local

import app.pocketharness.claude.BuildConfig
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.TimeoutCancellationException
import kotlinx.coroutines.delay
import kotlinx.coroutines.isActive
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import kotlinx.coroutines.withTimeout
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.buildJsonArray
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody
import okhttp3.Response
import okhttp3.WebSocket
import okhttp3.WebSocketListener
import okio.ByteString
import java.io.ByteArrayOutputStream
import java.util.Collections
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicInteger

/**
 * Android equivalent of the web CodeSandbox integration
 * (src/lib/codesandbox-sandbox.ts + @codesandbox/sdk):
 *
 * 1. REST (api.codesandbox.io, Bearer key): fork the default template,
 *    then POST /vm/{id}/start to boot/resume the VM and obtain the
 *    pitcher WebSocket URL + token.
 * 2. Pitcher protocol over WebSocket with MessagePack frames:
 *    client/join handshake, fs/mkdir + fs/writeFile project sync,
 *    shell/create for the command, shell/out + shell/exit notifications
 *    for output and completion, system/update keep-alive every 10s.
 *
 * Runs are short-lived: connect, sync, run one command, disconnect.
 * The sandbox itself is only hibernated by releaseSandboxLocal.
 */

internal const val SANDBOX_TOOL_NAME = "sandbox_run_command"
internal const val SANDBOX_WORKDIR = "/project/workspace"

internal const val SANDBOX_MAX_COMMAND_LENGTH = 4000
internal const val SANDBOX_MAX_SYNC_FILES = 250
internal const val SANDBOX_MAX_SYNC_BYTES = 5_000_000
private const val SANDBOX_MAX_OUTPUT_CHARS = 32_000
private const val CSB_API_BASE = "https://api.codesandbox.io"
private const val CSB_DEFAULT_TEMPLATE_ID = "pcz35m"
private const val PITCHER_PROTOCOL_VERSION = "0.367.10"
private const val PITCHER_REQUEST_TIMEOUT_MS = 180_000L

internal val CODE_SANDBOX_TOOL = LocalProviderTool(
    SANDBOX_TOOL_NAME,
    "Run a shell command in an isolated CodeSandbox VM that contains the current project files. Sandbox-only changes are ephemeral and do not modify the project files.",
    buildJsonObject {
        put("type", "object")
        put("properties", buildJsonObject {
            put("command", buildJsonObject {
                put("type", "string")
                put("description", "Shell command to run in the CodeSandbox workspace.")
            })
        })
        put("required", buildJsonArray { add(JsonPrimitive("command")) })
        put("additionalProperties", false)
    },
)

/** Build-time secret (BuildConfig, baked by CI) wins over the runtime Settings field. */
internal fun resolveCodeSandboxApiKey(preferences: JsonObject): String =
    BuildConfig.CSB_API_KEY.trim().ifBlank { preferences.str("codeSandboxApiKey").trim() }

internal fun validateSandboxCommandLocal(input: JsonObject): String {
    val command = input.str("command").trim()
    if (command.isEmpty()) throw IllegalArgumentException("sandbox_run_command requires a non-empty command.")
    if (command.length > SANDBOX_MAX_COMMAND_LENGTH) {
        throw IllegalArgumentException("Sandbox command must be under $SANDBOX_MAX_COMMAND_LENGTH characters.")
    }
    return command
}

internal fun formatSandboxOutputLocal(exitCode: Int, output: String?): String {
    val trimmed = output?.trimEnd().orEmpty()
    val text = "Exit code: $exitCode\n\n${trimmed.ifEmpty { "(no output)" }}"
    return if (text.length <= SANDBOX_MAX_OUTPUT_CHARS) text
    else text.take(SANDBOX_MAX_OUTPUT_CHARS) + "\n… output truncated …"
}

/** Carries a finished command's exit code + cleaned output (mirrors the SDK's CommandError). */
private class CommandExitException(val exitCode: Int, val output: String) :
    Exception("Command failed with exit code $exitCode")

/** A REJECTED pitcher response. [data] mirrors the wire error payload (e.g. raw-fs errno). */
private class PitcherException(val code: Int, message: String, val data: Any?) : Exception(message)

// ---------------------------------------------------------------------
// MessagePack codec (subset pitcher needs: nil/bool/int/float/string/
// bin/array/map; ext payloads are skipped as opaque bytes).
// ---------------------------------------------------------------------

private object MsgPack {
    fun encode(value: Any?): ByteArray {
        val out = ByteArrayOutputStream()
        writeValue(out, value)
        return out.toByteArray()
    }

    fun decode(bytes: ByteArray): Any? = Reader(bytes).readValue()

    private fun writeValue(out: ByteArrayOutputStream, value: Any?) {
        when (value) {
            null -> out.write(0xc0)
            is Boolean -> out.write(if (value) 0xc3 else 0xc2)
            is Int -> writeInt(out, value.toLong())
            is Long -> writeInt(out, value)
            is Double -> {
                out.write(0xcb)
                writeU64(out, value.toBits())
            }
            is String -> {
                val bytes = value.toByteArray(Charsets.UTF_8)
                writeStrHeader(out, bytes.size)
                out.write(bytes)
            }
            is ByteArray -> {
                writeBinHeader(out, value.size)
                out.write(value)
            }
            is Map<*, *> -> {
                writeMapHeader(out, value.size)
                for ((key, item) in value) {
                    writeValue(out, key)
                    writeValue(out, item)
                }
            }
            is List<*> -> {
                writeArrayHeader(out, value.size)
                for (item in value) writeValue(out, item)
            }
            else -> writeValue(out, value.toString())
        }
    }

    private fun writeInt(out: ByteArrayOutputStream, v: Long) {
        when {
            v in 0..127 -> out.write(v.toInt())
            v in -32..-1 -> out.write(v.toInt() and 0xff)
            v in 0..255 -> { out.write(0xcc); out.write(v.toInt()) }
            v in -128..-33 -> { out.write(0xd0); out.write(v.toInt()) }
            v in 256..65535 -> { out.write(0xcd); writeU16(out, v) }
            v in -32768..-129 -> { out.write(0xd1); writeU16(out, v) }
            v in 0..4294967295L -> { out.write(0xce); writeU32(out, v) }
            v in -2147483648L..-32769L -> { out.write(0xd2); writeU32(out, v) }
            v >= 0 -> { out.write(0xcf); writeU64(out, v) }
            else -> { out.write(0xd3); writeU64(out, v) }
        }
    }

    private fun writeU16(out: ByteArrayOutputStream, v: Long) {
        out.write((v ushr 8).toInt() and 0xff)
        out.write(v.toInt() and 0xff)
    }

    private fun writeU32(out: ByteArrayOutputStream, v: Long) {
        for (shift in 24 downTo 0 step 8) out.write((v ushr shift).toInt() and 0xff)
    }

    private fun writeU64(out: ByteArrayOutputStream, v: Long) {
        for (shift in 56 downTo 0 step 8) out.write((v ushr shift).toInt() and 0xff)
    }

    private fun writeStrHeader(out: ByteArrayOutputStream, size: Int) {
        when {
            size < 32 -> out.write(0xa0 or size)
            size < 256 -> { out.write(0xd9); out.write(size) }
            size < 65536 -> { out.write(0xda); writeU16(out, size.toLong()) }
            else -> { out.write(0xdb); writeU32(out, size.toLong()) }
        }
    }

    private fun writeBinHeader(out: ByteArrayOutputStream, size: Int) {
        when {
            size < 256 -> { out.write(0xc4); out.write(size) }
            size < 65536 -> { out.write(0xc5); writeU16(out, size.toLong()) }
            else -> { out.write(0xc6); writeU32(out, size.toLong()) }
        }
    }

    private fun writeArrayHeader(out: ByteArrayOutputStream, size: Int) {
        when {
            size < 16 -> out.write(0x90 or size)
            size < 65536 -> { out.write(0xdc); writeU16(out, size.toLong()) }
            else -> { out.write(0xdd); writeU32(out, size.toLong()) }
        }
    }

    private fun writeMapHeader(out: ByteArrayOutputStream, size: Int) {
        when {
            size < 16 -> out.write(0x80 or size)
            size < 65536 -> { out.write(0xde); writeU16(out, size.toLong()) }
            else -> { out.write(0xdf); writeU32(out, size.toLong()) }
        }
    }

    private class Reader(private val bytes: ByteArray) {
        private var pos = 0

        fun readValue(): Any? {
            val b = readByte()
            return when {
                b == 0xc0 -> null
                b == 0xc2 -> false
                b == 0xc3 -> true
                b == 0xca -> Float.fromBits(readU32().toInt()).toDouble()
                b == 0xcb -> Double.fromBits(readU64())
                b == 0xcc -> readU8().toLong()
                b == 0xcd -> readU16().toLong()
                b == 0xce -> readU32()
                b == 0xcf -> readU64().toLong()
                b == 0xd0 -> readU8().toByte().toLong()
                b == 0xd1 -> readU16().toShort().toLong()
                b == 0xd2 -> readU32().toInt().toLong()
                b == 0xd3 -> readU64()
                b == 0xc4 -> readBytes(readU8())
                b == 0xc5 -> readBytes(readU16())
                b == 0xc6 -> readBytes(readU32().toInt())
                b == 0xc7 -> { val n = readU8(); readByte(); readBytes(n) }
                b == 0xc8 -> { val n = readU16(); readByte(); readBytes(n) }
                b == 0xc9 -> { val n = readU32().toInt(); readByte(); readBytes(n) }
                b in 0xd4..0xd8 -> { val n = 1 shl (b - 0xd4); readByte(); readBytes(n) }
                b == 0xd9 -> readStr(readU8())
                b == 0xda -> readStr(readU16())
                b == 0xdb -> readStr(readU32().toInt())
                b == 0xdc -> readArray(readU16())
                b == 0xdd -> readArray(readU32().toInt())
                b == 0xde -> readMap(readU16())
                b == 0xdf -> readMap(readU32().toInt())
                b in 0xe0..0xff -> b.toByte().toLong()
                b in 0xa0..0xbf -> readStr(b and 0x1f)
                b in 0x90..0x9f -> readArray(b and 0x0f)
                b in 0x80..0x8f -> readMap(b and 0x0f)
                b in 0x00..0x7f -> b.toLong()
                else -> throw IllegalArgumentException("Unsupported msgpack byte: $b")
            }
        }

        private fun readStr(size: Int): String = String(readBytes(size), Charsets.UTF_8)

        private fun readArray(size: Int): List<Any?> = List(size) { readValue() }

        private fun readMap(size: Int): Map<String, Any?> {
            val map = LinkedHashMap<String, Any?>(size)
            repeat(size) {
                val key = readValue()?.toString().orEmpty()
                map[key] = readValue()
            }
            return map
        }

        private fun readByte(): Int {
            require(pos < bytes.size) { "Truncated msgpack payload" }
            return bytes[pos++].toInt() and 0xff
        }

        private fun readBytes(count: Int): ByteArray {
            require(count >= 0 && pos + count <= bytes.size) { "Truncated msgpack payload" }
            val slice = bytes.copyOfRange(pos, pos + count)
            pos += count
            return slice
        }

        private fun readU8(): Int = readByte()

        private fun readU16(): Int = (readByte() shl 8) or readByte()

        private fun readU32(): Long {
            var value = 0L
            repeat(4) { value = (value shl 8) or readByte().toLong() }
            return value
        }

        private fun readU64(): Long {
            var value = 0L
            repeat(8) { value = (value shl 8) or readByte().toLong() }
            return value
        }
    }
}

// ---------------------------------------------------------------------
// Pitcher WebSocket connection (request/response + notifications)
// ---------------------------------------------------------------------

private class PitcherConnection {
    @Volatile var socket: WebSocket? = null
    private val pending = ConcurrentHashMap<Int, CompletableDeferred<Any?>>()
    private val nextId = AtomicInteger(0)
    private val handlers = ConcurrentHashMap<String, MutableList<(Map<String, Any?>) -> Unit>>()
    @Volatile var failure: Throwable? = null
        private set

    fun onNotification(method: String, handler: (Map<String, Any?>) -> Unit) {
        handlers.computeIfAbsent(method) { Collections.synchronizedList(mutableListOf()) }.add(handler)
    }

    suspend fun request(method: String, params: Map<String, Any?>): Any? {
        failure?.let { throw IllegalStateException("Pitcher connection closed: ${it.message}", it) }
        val id = nextId.getAndIncrement()
        val deferred = CompletableDeferred<Any?>()
        pending[id] = deferred
        val payload = linkedMapOf<String, Any?>("method" to method, "params" to params, "id" to id)
        try {
            val ws = socket ?: throw IllegalStateException("Pitcher socket is not connected")
            if (!ws.send(ByteString.of(*MsgPack.encode(payload)))) {
                throw IllegalStateException("WebSocket send queue is full")
            }
            return withTimeout(PITCHER_REQUEST_TIMEOUT_MS) { deferred.await() }
        } catch (error: TimeoutCancellationException) {
            throw IllegalStateException("Pitcher message $method timed out")
        } finally {
            pending.remove(id)
        }
    }

    fun onFrame(bytes: ByteArray) {
        val decoded = try {
            MsgPack.decode(bytes)
        } catch (error: Throwable) {
            fail(IllegalStateException("Failed to decode pitcher message", error))
            return
        }
        val map = decoded as? Map<*, *> ?: return
        val id = (map["id"] as? Number)?.toInt()
        if (id != null) {
            val deferred = pending[id] ?: return
            val err = map["error"] as? Map<*, *>
            if (err != null) {
                val code = (err["code"] as? Number)?.toInt() ?: -1
                val message = err["message"]?.toString() ?: "Pitcher request failed"
                deferred.completeExceptionally(PitcherException(code, message, err["data"]))
            } else {
                deferred.complete(map["result"])
            }
            return
        }
        val method = map["method"]?.toString() ?: return
        @Suppress("UNCHECKED_CAST")
        val params = map["params"] as? Map<String, Any?> ?: return
        handlers[method]?.forEach { handler ->
            try {
                handler(params)
            } catch (_: Throwable) {
                // Notification handlers must never break frame routing.
            }
        }
    }

    fun fail(error: Throwable) {
        if (failure == null) failure = error
        val waiting = pending.values.toList()
        pending.clear()
        waiting.forEach { it.completeExceptionally(error) }
    }

    fun close() {
        try {
            socket?.close(1000, null)
        } catch (_: Throwable) {
        }
        socket = null
    }
}

private class PitcherListener(
    private val connection: PitcherConnection,
    private val opened: CompletableDeferred<Unit>,
) : WebSocketListener() {
    override fun onOpen(webSocket: WebSocket, response: Response) {
        opened.complete(Unit)
    }

    override fun onMessage(webSocket: WebSocket, bytes: ByteString) {
        connection.onFrame(bytes.toByteArray())
    }

    override fun onFailure(webSocket: WebSocket, t: Throwable, response: Response?) {
        connection.fail(t)
        if (!opened.isCompleted) opened.completeExceptionally(t)
    }

    override fun onClosed(webSocket: WebSocket, code: Int, reason: String) {
        val error = IllegalStateException("WebSocket closed (code $code): $reason")
        connection.fail(error)
        if (!opened.isCompleted) opened.completeExceptionally(error)
    }
}

// ---------------------------------------------------------------------
// CodeSandbox REST API (fork + start VM + hibernate)
// ---------------------------------------------------------------------

internal data class VmStartResult(
    val pitcherUrl: String,
    val pitcherToken: String,
    val workspacePath: String,
    val userWorkspacePath: String,
)

internal object CsSandboxApi {
    private val http = OkHttpClient.Builder()
        .connectTimeout(30, TimeUnit.SECONDS)
        .readTimeout(60, TimeUnit.SECONDS)
        .writeTimeout(60, TimeUnit.SECONDS)
        .build()

    private fun call(apiKey: String, path: String, body: JsonObject): JsonObject {
        val request = Request.Builder()
            .url(CSB_API_BASE + path)
            .header("Authorization", "Bearer $apiKey")
            .header("Content-Type", "application/json")
            .post(body.toString().toRequestBody("application/json".toMediaType()))
            .build()
        http.newCall(request).execute().use { response ->
            val text = response.body?.string().orEmpty()
            if (!response.isSuccessful) {
                throw IllegalStateException("CodeSandbox API $path failed (HTTP ${response.code}): ${text.take(500)}")
            }
            return if (text.isBlank()) buildJsonObject { } else parseJsonObject(text)
        }
    }

    fun forkSandbox(apiKey: String): String {
        // Mirrors SDK sandboxes.create() defaults: public-hosts privacy
        // (2, private_preview=false), tags ["sdk"], path "/SDK".
        val body = buildJsonObject {
            put("privacy", JsonPrimitive(2))
            put("tags", buildJsonArray { add(JsonPrimitive("sdk")) })
            put("path", JsonPrimitive("/SDK"))
            put("private_preview", JsonPrimitive(false))
        }
        val created = call(apiKey, "/sandbox/$CSB_DEFAULT_TEMPLATE_ID/fork", body)
        return created.str("id").ifBlank {
            throw IllegalStateException("CodeSandbox fork response is missing the sandbox id")
        }
    }

    suspend fun startVm(apiKey: String, sandboxId: String, retries: Int = 3, delayMs: Long = 200): VmStartResult {
        var lastError: Throwable? = null
        repeat(retries) { attempt ->
            try {
                val body = call(apiKey, "/vm/$sandboxId/start", buildJsonObject { })
                val url = body.str("pitcher_url")
                val token = body.str("pitcher_token")
                if (url.isBlank() || token.isBlank()) {
                    throw IllegalStateException("CodeSandbox start response is missing pitcher connection info")
                }
                return VmStartResult(url, token, body.str("workspace_path"), body.str("user_workspace_path"))
            } catch (error: Exception) {
                if (error is CancellationException) throw error
                lastError = error
                if (attempt < retries - 1) delay(delayMs)
            }
        }
        throw IllegalStateException("Failed to start VM $sandboxId: ${lastError?.message ?: "unknown error"}")
    }

    fun hibernate(apiKey: String, sandboxId: String) {
        try {
            call(apiKey, "/vm/$sandboxId/hibernate", buildJsonObject { })
        } catch (_: Throwable) {
            // The sandbox may already be hibernating or expired.
        }
    }
}

// ---------------------------------------------------------------------
// Sandbox command execution (mirrors web runSandboxCommand)
// ---------------------------------------------------------------------

/**
 * Boots/resumes a CodeSandbox VM, syncs [files] (path → content) into the
 * workspace, runs [command], and returns (sandboxId, formatted output).
 * Non-zero exits are formatted (not thrown), exactly like the web path.
 */
internal suspend fun executeSandboxCommandLocal(
    apiKey: String,
    existingSandboxId: String?,
    command: String,
    files: List<Pair<String, String>>,
): Pair<String, String> = withContext(Dispatchers.IO) {
    // REST phase (errors propagate unwrapped, like the web resume/create).
    var sandboxId = existingSandboxId?.takeIf { it.isNotBlank() }
    var start: VmStartResult
    if (sandboxId != null) {
        try {
            start = CsSandboxApi.startVm(apiKey, sandboxId, retries = 3, delayMs = 500)
        } catch (_: Exception) {
            sandboxId = CsSandboxApi.forkSandbox(apiKey)
            start = CsSandboxApi.startVm(apiKey, sandboxId, retries = 3, delayMs = 200)
        }
    } else {
        sandboxId = CsSandboxApi.forkSandbox(apiKey)
        start = CsSandboxApi.startVm(apiKey, sandboxId, retries = 3, delayMs = 200)
    }
    val resolvedSandboxId = checkNotNull(sandboxId) { "CodeSandbox sandbox id missing" }

    val connection = PitcherConnection()
    val keepAliveScope = CoroutineScope(Dispatchers.IO + SupervisorJob())
    var keepAlive: Job? = null
    try {
        val wsClient = OkHttpClient.Builder()
            .connectTimeout(30, TimeUnit.SECONDS)
            .readTimeout(0, TimeUnit.SECONDS)
            .pingInterval(20, TimeUnit.SECONDS)
            .build()
        val opened = CompletableDeferred<Unit>()
        val wsUrl = "${start.pitcherUrl}/?token=${start.pitcherToken}"
        connection.socket = wsClient.newWebSocket(
            Request.Builder().url(wsUrl).build(),
            PitcherListener(connection, opened),
        )
        withTimeout(30_000) { opened.await() }

        connection.request(
            "client/join",
            linkedMapOf<String, Any?>(
                "clientInfo" to linkedMapOf<String, Any?>(
                    "protocolVersion" to PITCHER_PROTOCOL_VERSION,
                    "appId" to "sdk",
                ),
                "asyncProgress" to true,
                "subscriptions" to linkedMapOf<String, Any?>(
                    "client" to linkedMapOf<String, Any?>("status" to true),
                    "file" to linkedMapOf<String, Any?>("status" to true, "selection" to true, "ot" to true),
                    "fs" to linkedMapOf<String, Any?>("operations" to true),
                    "git" to linkedMapOf<String, Any?>("status" to true, "operations" to true),
                    "port" to linkedMapOf<String, Any?>("status" to true),
                    "setup" to linkedMapOf<String, Any?>("progress" to true),
                    "shell" to linkedMapOf<String, Any?>("status" to true),
                    "system" to linkedMapOf<String, Any?>("metrics" to true),
                ),
            ),
        )

        // Keep the VM awake while we sync + run (SDK: system/update every 10s).
        keepAlive = keepAliveScope.launch {
            while (isActive) {
                delay(10_000)
                try {
                    connection.request("system/update", emptyMap<String, Any?>())
                } catch (error: CancellationException) {
                    throw error
                } catch (_: Throwable) {
                    // Tolerated: the next request surfaces real failures.
                }
            }
        }

        try {
            val workdir = start.workspacePath.ifBlank { SANDBOX_WORKDIR }
            val createCwd = start.userWorkspacePath.ifBlank { workdir }

            val directories = files.map { (path) ->
                val parts = path.split("/").dropLast(1)
                if (parts.isEmpty()) workdir else "$workdir/${parts.joinToString("/")}"
            }.toSortedSet()
            for (directory in directories) {
                try {
                    connection.request("fs/mkdir", linkedMapOf<String, Any?>("path" to directory, "recursive" to true))
                } catch (_: Throwable) {
                    // Directory may already exist; mirrors the web ignore.
                }
            }
            for ((path, content) in files) {
                try {
                    connection.request(
                        "fs/writeFile",
                        linkedMapOf<String, Any?>(
                            "path" to "$workdir/$path",
                            "content" to content.toByteArray(Charsets.UTF_8),
                            "create" to true,
                            "overwrite" to true,
                        ),
                    )
                } catch (error: PitcherException) {
                    val errno = (error.data as? Map<*, *>)?.get("errno")?.toString() ?: "null"
                    throw IllegalStateException("$errno: ${error.message}")
                }
            }

            // Collect shell output/exit by shellId (registered before
            // shell/create so fast commands cannot race the listeners).
            val outputs = ConcurrentHashMap<String, MutableList<String>>()
            val exits = ConcurrentHashMap<String, CompletableDeferred<Int?>>()
            fun outputList(shellId: String): MutableList<String> =
                outputs.computeIfAbsent(shellId) { Collections.synchronizedList(mutableListOf()) }
            fun exitDeferred(shellId: String): CompletableDeferred<Int?> =
                exits.computeIfAbsent(shellId) { CompletableDeferred() }
            connection.onNotification("shell/out") { params ->
                val shellId = params["shellId"]?.toString() ?: return@onNotification
                val out = params["out"]?.toString() ?: return@onNotification
                if (out.startsWith("[CODESANDBOX]")) return@onNotification
                val list = outputList(shellId)
                synchronized(list) {
                    list.add(out)
                    if (list.size > 1000) list.removeAt(0)
                }
            }
            connection.onNotification("shell/exit") { params ->
                val shellId = params["shellId"]?.toString() ?: return@onNotification
                exitDeferred(shellId).complete((params["exitCode"] as? Number)?.toInt())
            }
            connection.onNotification("shell/terminate") { params ->
                val shellId = params["shellId"]?.toString() ?: return@onNotification
                exitDeferred(shellId).complete(null)
            }

            val escapedCommand = command.replace("'", "'\\''")
            val fullCommand = "cd $workdir && source \$HOME/.private/.env 2>/dev/null || true && bash -c '$escapedCommand'"
            val createResult = connection.request(
                "shell/create",
                linkedMapOf<String, Any?>(
                    "command" to fullCommand,
                    "cwd" to createCwd,
                    "size" to linkedMapOf<String, Any?>("cols" to 128, "rows" to 24),
                    "type" to "TERMINAL",
                    "isSystemShell" to true,
                ),
            ) as? Map<*, *> ?: throw IllegalStateException("Unexpected shell/create response")
            val shellId = createResult["shellId"]?.toString().orEmpty()
            if (shellId.isBlank()) throw IllegalStateException("shell/create response is missing shellId")
            val status = createResult["status"]?.toString().orEmpty()
            if (status == "ERROR" || status == "KILLED") {
                val buffer = (createResult["buffer"] as? List<*>)?.map { it.toString() } ?: emptyList()
                throw IllegalStateException("Failed to create shell: ${buffer.joinToString("\n")}")
            }

            val exitGate = exitDeferred(shellId)
            while (!exitGate.isCompleted) {
                connection.failure?.let { throw it }
                delay(200)
            }
            val exitCode = exitGate.await()
            val chunks = outputList(shellId)
            val joined = synchronized(chunks) { chunks.toList() }.joinToString("\n")
            val cleaned = joined.replace(
                Regex("Error: failed to exec in podman container: exit status 1[\\s\\S]*$"),
                "",
            )
            if (exitCode == 0) {
                Pair(resolvedSandboxId, formatSandboxOutputLocal(0, cleaned))
            } else {
                throw CommandExitException(exitCode ?: 1, cleaned)
            }
        } catch (error: CommandExitException) {
            Pair(resolvedSandboxId, formatSandboxOutputLocal(error.exitCode, error.output))
        }
    } catch (error: CancellationException) {
        throw error
    } catch (error: Throwable) {
        if (error is IllegalStateException && error.message?.startsWith("CodeSandbox error:") == true) throw error
        throw IllegalStateException("CodeSandbox error: ${error.message ?: "CodeSandbox command failed"}")
    } finally {
        keepAlive?.cancel()
        connection.close()
    }
}
