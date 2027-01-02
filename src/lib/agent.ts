import { and, asc, desc, eq, sql } from "drizzle-orm";
import { db } from "@/db";
import { messages, projects, providers, runs, sessions, toolActions } from "@/db/schema";
import { callProvider, type ChatMode, type ProviderConnection } from "./provider";
import type { AttachmentDTO, MessageDTO } from "./types";
import { messageDTO } from "./records";
import { isVisionModel, resolveMediaConnection, type MediaKind } from "./media-models";
import { fetchProviderModels } from "./provider-models";
import { decryptSecret } from "./secrets";
import { connectorProviderTools, connectorToolInfo, executeConnectorTool } from "./connectors";
import { executeExaSearch, executeWebTool, EXA_TOOLS, resolveExaApiKey, WEB_TOOLS } from "./web-tools";
import {
  MEDIA_MUTATION_TOOLS,
  MEDIA_MUTATING_TOOL_NAMES,
  MEDIA_READ_TOOLS,
  PDF_MUTATION_TOOLS,
  PDF_READ_TOOLS,
  commitMediaMutation,
  executeMediaReadTool,
  generateProviderImage,
  generatedImageName,
} from "./media-tools";
import {
  DATA_TOOLS,
  SQL_TOOL_NAME,
  SQL_TOOLS,
  commitSqlQuery,
  executeDataReadTool,
  isSqlConfigured,
} from "./data-tools";
import {
  RESEARCH_TOOLS,
  SEARXNG_TOOLS,
  SEARCH_API_TOOLS,
  availableSearchApiTools,
  executeResearchTool,
  resolveSearxngInstance,
} from "./research-tools";
import { VOICE_MUTATION_TOOLS, VOICE_TOOL_NAME, commitVoiceMutation, voiceToolsConfigured } from "./voice-tools";
import { PUBLIC_API_TOOLS, PUBLIC_API_TOOL_NAMES, executePublicApiTool } from "./public-api-tools";
import { getAppPreferences } from "./preferences-store";
import {
  clearRunCancellation,
  isRunCancellationRequested,
  registerRunController,
  unregisterRunController,
} from "./run-cancellation";
import { trimHistoricalImages } from "./chat-context";
import { memories } from "@/db/schema";
import {
  commitMutation,
  DEFAULT_GENERAL_ASSISTANT_SYSTEM_PROMPT,
  DEFAULT_SYSTEM_PROMPT,
  executeReadTool,
  HARNESS_TOOLS,
  MUTATING_TOOLS,
} from "./harness-tools";
import {
  CODESANDBOX_TOOL_NAME,
  codeSandboxTool,
  isCodeSandboxConfigured,
  releaseSandbox,
  runSandboxCommand,
} from "./codesandbox-sandbox";
import {
  PISTON_TOOL_NAME,
  executePistonRun,
  pistonTool,
} from "./piston-runtime";

type RawMessage = Record<string, unknown>;
type TurnResult = { callId: string; content: string; isError?: boolean };
/** Run modes: fast/reasoning map to provider params; direct is the default general-assistant plain chat with no tools. */
export type RunMode = ChatMode | "direct";
type RunState = { messages: RawMessage[]; pendingResults: TurnResult[]; sandboxId?: string; mode?: RunMode };

const MEDIA_READ_TOOL_NAMES = new Set([...MEDIA_READ_TOOLS, ...PDF_READ_TOOLS].map((tool) => tool.name));
const DATA_TOOL_NAMES = new Set(DATA_TOOLS.map((tool) => tool.name));
const RESEARCH_TOOL_NAMES = new Set([...RESEARCH_TOOLS, ...SEARXNG_TOOLS, ...SEARCH_API_TOOLS].map((tool) => tool.name));

function parseState(value: Record<string, unknown> | null): RunState {
  const rawMessages = value?.messages;
  const rawResults = value?.pendingResults;
  return {
    messages: Array.isArray(rawMessages) ? (rawMessages as RawMessage[]) : [],
    pendingResults: Array.isArray(rawResults) ? (rawResults as TurnResult[]) : [],
    ...(typeof value?.sandboxId === "string" && value.sandboxId ? { sandboxId: value.sandboxId } : {}),
    ...(value?.mode === "reasoning" || value?.mode === "fast" || value?.mode === "direct" ? { mode: value.mode as RunMode } : {}),
  };
}

function stateJSON(state: RunState): Record<string, unknown> {
  return {
    messages: state.messages,
    pendingResults: state.pendingResults,
    ...(state.sandboxId ? { sandboxId: state.sandboxId } : {}),
    ...(state.mode ? { mode: state.mode } : {}),
  };
}

function connectionFor(row: typeof providers.$inferSelect): ProviderConnection {
  return {
    protocol: row.protocol === "anthropic" ? "anthropic" : "openai",
    baseUrl: row.baseUrl,
    model: row.model,
    apiKey: decryptSecret(row.apiKeyEncrypted),
    maxTokens: row.maxTokens,
    temperature: row.temperature,
  };
}

/**
 * Resolve a (provider, model) connection able to serve a media kind,
 * auto-switching away from the session provider when its chat model cannot
 * (e.g. an Anthropic/text-only session with an Agnes AI provider configured
 * gets agnes-image-2.5-flash). Returns null when nothing qualifies.
 */
async function resolveMedia(kind: MediaKind, preferredProviderId: string | null, explicitModel?: string, signal?: AbortSignal) {
  const rows = await db.select().from(providers);
  const candidates = rows.map((row) => ({
    id: row.id,
    name: row.name,
    protocol: row.protocol === "anthropic" ? ("anthropic" as const) : ("openai" as const),
    baseUrl: row.baseUrl,
    model: row.model,
    apiKey: decryptSecret(row.apiKeyEncrypted),
  }));
  candidates.sort((a, b) => (a.id === preferredProviderId ? -1 : b.id === preferredProviderId ? 1 : 0));
  return resolveMediaConnection({
    kind,
    providers: candidates,
    fetchModels: (candidate) => fetchProviderModels(candidate),
    explicitModel,
    signal,
  });
}

/** Vision connection for analyze_image/ocr_image: keeps the run connection when its model can see images, else auto-switches to one that can. */
async function visionConnection(connection: ProviderConnection, provider: typeof providers.$inferSelect, signal?: AbortSignal): Promise<ProviderConnection> {
  if (isVisionModel(connection.model)) return connection;
  const resolved = await resolveMedia("vision", provider.id, undefined, signal);
  return resolved?.connection ?? connection;
}

/**
 * Direct image generation from the chat UI (no agent loop): generates one
 * image and stores it as an assistant message with the image attached, so it
 * renders inline in chat. When the session has a project, the image is also
 * saved as assets/generated-<slug>.<ext> in the Files tab. Throws on failure
 * (provider errors, SSRF guards); the caller (API route) catches and reports.
 */
export async function generateImageMessage(input: {
  sessionId: string;
  prompt: string;
  model?: string;
  size?: string;
}): Promise<MessageDTO> {
  const [session] = await db.select().from(sessions).where(eq(sessions.id, input.sessionId)).limit(1);
  if (!session) throw new Error("Session not found.");
  if (!session.providerId) throw new Error("No provider is configured for this session. Add one in Settings first.");
  const [provider] = await db.select().from(providers).where(eq(providers.id, session.providerId)).limit(1);
  if (!provider) throw new Error("No provider is configured for this session. Add one in Settings first.");
  const resolved = await resolveMedia("image", provider.id, input.model);
  const generated = await generateProviderImage(
    resolved?.connection ?? connectionFor(provider),
    { prompt: input.prompt, model: resolved?.model ?? input.model, size: input.size },
  );
  const prompt = input.prompt.trim();
  const attachment: AttachmentDTO = {
    name: generatedImageName(prompt, generated.mime),
    mime: generated.mime,
    data: generated.dataB64,
    size: Buffer.from(generated.dataB64, "base64").length,
  };
  const content = `🖼️ Generated with ${generated.model} via ${resolved?.providerName ?? provider.name} (${generated.size})${session.projectId ? " — saved to assets/ in Files." : ""}`;
  if (session.projectId) {
    const { upsertBinaryFile } = await import("./media-tools");
    await upsertBinaryFile(session.projectId, `assets/${attachment.name}`, generated.dataB64);
  }
  const row = await addMessage({
    sessionId: input.sessionId,
    role: "assistant",
    content,
    attachments: [attachment],
    status: "complete",
  });
  return messageDTO(row);
}

function safeError(error: unknown, credential = "") {
  const message = error instanceof Error ? error.message : "Unexpected harness failure";
  return credential ? message.split(credential).join("[redacted]") : message;
}

async function nextSequence(sessionId: string) {
  const [result] = await db
    .select({ maximum: sql<number>`coalesce(max(${messages.sequence}), 0)` })
    .from(messages)
    .where(eq(messages.sessionId, sessionId));
  return Number(result?.maximum ?? 0) + 1;
}

async function addMessage(
  values: Omit<typeof messages.$inferInsert, "sequence"> & { sequence?: number },
) {
  const sequence = values.sequence ?? (await nextSequence(values.sessionId));
  const [row] = await db.insert(messages).values({ ...values, sequence }).returning();
  return row;
}

function appendToolResults(
  protocol: string,
  conversation: RawMessage[],
  results: TurnResult[],
) {
  if (protocol === "anthropic") {
    conversation.push({
      role: "user",
      content: results.map((result) => ({
        type: "tool_result",
        tool_use_id: result.callId,
        content: result.content,
        is_error: result.isError === true,
      })),
    });
  } else {
    for (const result of results) {
      conversation.push({
        role: "tool",
        tool_call_id: result.callId,
        content: result.content,
      });
    }
  }
}

async function failRun(runId: string, sessionId: string, error: string) {
  const [run] = await db.select().from(runs).where(eq(runs.id, runId)).limit(1);
  const sandboxId = parseState(run?.state ?? null).sandboxId;
  if (sandboxId) await releaseSandbox(sandboxId);
  await db
    .update(runs)
    .set({
      status: "failed",
      error: error.slice(0, 1600),
      durationMs: run ? Date.now() - run.startedAt.getTime() : 0,
      completedAt: new Date(),
    })
    .where(eq(runs.id, runId));
  await db.update(sessions).set({ status: "idle", updatedAt: new Date() }).where(eq(sessions.id, sessionId));
  return { runId, status: "failed" as const };
}

async function cancelRun(runId: string, sessionId: string, startedAt: Date) {
  const [run] = await db.select().from(runs).where(eq(runs.id, runId)).limit(1);
  const sandboxId = parseState(run?.state ?? null).sandboxId;
  if (sandboxId) await releaseSandbox(sandboxId);
  await db
    .update(runs)
    .set({
      status: "cancelled",
      error: "Stopped by user.",
      durationMs: Date.now() - startedAt.getTime(),
      completedAt: new Date(),
    })
    .where(eq(runs.id, runId));
  await db.update(sessions).set({ status: "idle", updatedAt: new Date() }).where(eq(sessions.id, sessionId));
  return { runId, status: "cancelled" as const };
}

export async function driveRun(runId: string): Promise<{ runId: string; status: string }> {
  const controller = registerRunController(runId);
  try {
    return await driveRunLoop(runId, controller.signal);
  } finally {
    unregisterRunController(runId);
  }
}

async function driveRunLoop(runId: string, signal: AbortSignal): Promise<{ runId: string; status: string }> {
  const [run] = await db.select().from(runs).where(eq(runs.id, runId)).limit(1);
  if (!run) throw new Error("Run not found.");
  const [session] = await db.select().from(sessions).where(eq(sessions.id, run.sessionId)).limit(1);
  const [provider] = await db.select().from(providers).where(eq(providers.id, run.providerId)).limit(1);
  if (!session || !provider) return failRun(runId, run.sessionId, "The session or provider no longer exists.");
  const connection = connectionFor(provider);
  const preferences = await getAppPreferences();
  const savedMemories = preferences.memoryEnabled ? await db.select().from(memories) : [];
  const personalization = [
    preferences.globalInstructions ? `User instructions:\n${preferences.globalInstructions}` : "",
    savedMemories.length ? `User-approved memories:\n${savedMemories.map((memory) => `- ${memory.content}`).join("\n")}` : "",
    preferences.locationMetadata && preferences.deviceRegion ? `User-enabled coarse device region/timezone: ${preferences.deviceRegion}. Do not infer a precise location.` : "",
  ].filter(Boolean).join("\n\n");
  const state = parseState(run.state);
  const runModeValue = state.mode;
  const directChat = runModeValue === "direct";
  const hasProject = Boolean(session.projectId);
  const codeSandboxEnabled = !directChat && hasProject && preferences.codeSandbox && isCodeSandboxConfigured(preferences.codeSandboxApiKey);
  const pistonEnabled = !directChat && preferences.pistonRuntime;
  const sandboxNote = codeSandboxEnabled
    ? "\n\nCodeSandbox sandbox availability:\n- Use sandbox_run_command to run real shell commands and code in an isolated CodeSandbox VM with the current project files synced.\n- Sandbox-only file changes are ephemeral and do not modify saved project files. Use write_file, patch_file, and delete_file for durable edits."
    : "";
  const directNote = directChat
    ? "\n\nAssistant chat mode: this is a plain conversation with no tools available. Answer directly and concisely; do not claim to have inspected files or the web."
    : "";
  // Sessions created before Assistant became the default store the coding
  // harness prompt; in direct mode use the general-assistant prompt instead,
  // unless the user customized the session instructions themselves.
  const customSystemPrompt = session.systemPrompt && session.systemPrompt !== DEFAULT_SYSTEM_PROMPT ? session.systemPrompt : "";
  const baseSystemPrompt = directChat
    ? customSystemPrompt || DEFAULT_GENERAL_ASSISTANT_SYSTEM_PROMPT
    : session.systemPrompt || DEFAULT_SYSTEM_PROMPT;
  const pistonNote = pistonEnabled
    ? "\n\nRemote code execution availability:\n- Use run_code to execute single-file programs (Python, JavaScript, TypeScript, Go, Rust, Java, C, C++, Bash, and more) on the free Piston API. The code is sent to the public emkc.org service — never put secrets in it.\n- run_code is ephemeral and has no project filesystem: paste the complete program. For whole-project shell commands (npm install/test/dev), use sandbox_run_command when available."
    : "";
  const projectlessNote = !hasProject && !directChat
    ? "\n\nNo project is open (standalone chat): file tools, data/media file tools, and the CodeSandbox sandbox are unavailable because this session is stored without a project. Answer from the conversation; web, research, public-API tools, and run_code remain available. Suggest creating a project when file access or whole-project builds are needed."
    : "";
  const systemPrompt = `${baseSystemPrompt}${personalization ? `\n\n${personalization}` : ""}${sandboxNote}${pistonNote}${projectlessNote}${directNote}`;
  const remoteTools = !directChat && preferences.networkEgress && preferences.connectorDiscovery ? await connectorProviderTools() : [];
  const webTools = !directChat && preferences.networkEgress && preferences.webSearch && preferences.toolAccess !== "on_demand" ? WEB_TOOLS : [];
  const exaTools = !directChat && preferences.networkEgress && preferences.exaSearch && preferences.toolAccess !== "on_demand" && Boolean(resolveExaApiKey(preferences.exaApiKey)) ? EXA_TOOLS : [];
  const anyOpenaiProvider = provider.protocol === "openai"
    || (await db.select({ protocol: providers.protocol }).from(providers)).some((row) => row.protocol === "openai");
  const mediaTools = directChat || !hasProject ? [] : [
    ...(preferences.imageTools ? MEDIA_READ_TOOLS : []),
    ...(preferences.imageTools && anyOpenaiProvider ? MEDIA_MUTATION_TOOLS : []),
    ...(preferences.pdfTools ? [...PDF_READ_TOOLS, ...PDF_MUTATION_TOOLS] : []),
  ];
  const researchTools = !directChat && preferences.networkEgress && preferences.webSearch && preferences.toolAccess !== "on_demand" ? RESEARCH_TOOLS : [];
  const publicApiTools = !directChat && preferences.networkEgress && preferences.webSearch && preferences.toolAccess !== "on_demand" ? PUBLIC_API_TOOLS : [];
  const searxngTools = researchTools.length && resolveSearxngInstance(preferences) ? SEARXNG_TOOLS : [];
  const searchApiTools = !directChat && preferences.networkEgress && preferences.searchApiTools && preferences.toolAccess !== "on_demand" ? availableSearchApiTools(preferences) : [];
  const dataToolList = !directChat && hasProject && preferences.dataTools ? DATA_TOOLS : [];
  const sqlToolList = !directChat && preferences.networkEgress && preferences.sqlTools && isSqlConfigured(preferences.sqlConnectionString) ? SQL_TOOLS : [];
  const voiceToolList = !directChat && hasProject && preferences.networkEgress && preferences.voiceTools && voiceToolsConfigured(preferences) ? VOICE_MUTATION_TOOLS : [];
  const fileTools = directChat || !hasProject ? [] : HARNESS_TOOLS.filter((tool) => preferences.fileTools || !MUTATING_TOOLS.has(tool.name));
  const availableTools = directChat ? [] : [...fileTools, ...(codeSandboxEnabled ? [codeSandboxTool()] : []), ...(pistonEnabled ? [pistonTool()] : []), ...webTools, ...exaTools, ...dataToolList, ...researchTools, ...publicApiTools, ...searxngTools, ...searchApiTools, ...mediaTools, ...sqlToolList, ...voiceToolList, ...remoteTools];
  if (state.pendingResults.length) {
    appendToolResults(provider.protocol, state.messages, state.pendingResults);
    state.pendingResults = [];
  }
  let steps = run.steps;
  let inputTokens = run.inputTokens;
  let outputTokens = run.outputTokens;

  const cancellationRequested = () => isRunCancellationRequested(runId, signal);
  const persistState = () =>
    db.update(runs).set({ state: stateJSON(state), steps, inputTokens, outputTokens }).where(eq(runs.id, runId));
  const stopIfCancelled = async (): Promise<{ runId: string; status: string } | null> => {
    if (!cancellationRequested()) return null;
    await persistState();
    return cancelRun(runId, session.id, run.startedAt);
  };

  while (steps < session.maxSteps) {
    const stoppedAtLoopTop = await stopIfCancelled();
    if (stoppedAtLoopTop) return stoppedAtLoopTop;
    let reply;
    try {
      reply = await callProvider(connection, {
        system: systemPrompt,
        messages: state.messages,
        tools: availableTools,
        retries: preferences.providerRetry ? 1 : 0,
        mode: directChat ? undefined : runModeValue,
        maxTokens: state.mode === "reasoning"
          ? Math.min(64_000, Math.max(connection.maxTokens * 2, 8192))
          : connection.maxTokens,
        signal,
      });
    } catch (error) {
      await db.update(runs).set({ state: stateJSON(state) }).where(eq(runs.id, runId));
      if (cancellationRequested()) return cancelRun(runId, session.id, run.startedAt);
      return failRun(runId, session.id, safeError(error, connection.apiKey));
    }

    steps += 1;
    inputTokens += reply.inputTokens;
    outputTokens += reply.outputTokens;
    state.messages.push(reply.rawMessage);
    state.pendingResults = [];

    if (reply.text.trim()) {
      await addMessage({
        sessionId: session.id,
        runId,
        role: "assistant",
        content: reply.text,
        status: "complete",
      });
    }

    await db
      .update(runs)
      .set({ steps, inputTokens, outputTokens, state: stateJSON(state) })
      .where(eq(runs.id, runId));

    if (!reply.calls.length) {
      const stoppedBeforeComplete = await stopIfCancelled();
      if (stoppedBeforeComplete) return stoppedBeforeComplete;
      if (state.sandboxId) {
        const sandboxId = state.sandboxId;
        delete state.sandboxId;
        await releaseSandbox(sandboxId);
      }
      await db
        .update(runs)
        .set({
          status: "completed",
          durationMs: Date.now() - run.startedAt.getTime(),
          completedAt: new Date(),
          state: stateJSON(state),
        })
        .where(eq(runs.id, runId));
      await db.update(sessions).set({ status: "idle", updatedAt: new Date() }).where(eq(sessions.id, session.id));
      return { runId, status: "completed" };
    }

    const turnResults: TurnResult[] = [];
    let pendingCount = 0;
    for (const [callIndex, call] of reply.calls.entries()) {
      if (callIndex > 0 && cancellationRequested()) {
        for (const remaining of reply.calls.slice(callIndex)) {
          turnResults.push({ callId: remaining.id, content: "Cancelled by user before this tool ran.", isError: true });
        }
        break;
      }
      const remoteInfo = call.name.startsWith("mcp_") ? await connectorToolInfo(call.name) : null;
      const remoteNeedsApproval = Boolean(remoteInfo && !remoteInfo.tool.readOnly);
      const isSandboxCall = call.name === CODESANDBOX_TOOL_NAME;
      const isPistonCall = call.name === PISTON_TOOL_NAME;
      const toolMessage = await addMessage({
        sessionId: session.id,
        runId,
        role: "tool",
        toolName: call.name,
        providerCallId: call.id,
        toolInput: call.input,
        status: "running",
      });

      if (isSandboxCall && !codeSandboxEnabled) {
        const result = "The CodeSandbox sandbox tool is disabled. Enable it in Capabilities and add a CodeSandbox API key there (or set CSB_API_KEY on the backend).";
        await db.update(messages).set({ status: "failed", toolOutput: result }).where(eq(messages.id, toolMessage.id));
        turnResults.push({ callId: call.id, content: result, isError: true });
        continue;
      }

      if (isPistonCall && !pistonEnabled) {
        const result = "The remote code execution tool is disabled. Enable \u201cRemote code execution (Piston)\u201d in Capabilities.";
        await db.update(messages).set({ status: "failed", toolOutput: result }).where(eq(messages.id, toolMessage.id));
        turnResults.push({ callId: call.id, content: result, isError: true });
        continue;
      }

      if (remoteNeedsApproval) {
        try {
          const preview = { path: null, diff: `Remote MCP mutation: ${call.name}\n${JSON.stringify(call.input, null, 2)}` };
          await db.insert(toolActions).values({
            runId,
            sessionId: session.id,
            messageId: toolMessage.id,
            providerCallId: call.id,
            toolName: call.name,
            input: call.input,
            path: preview.path,
            diff: preview.diff,
          });
          await db
            .update(messages)
            .set({ status: "awaiting_approval", toolOutput: "Waiting for a human decision." })
            .where(eq(messages.id, toolMessage.id));
          pendingCount += 1;
        } catch (error) {
          const result = safeError(error);
          await db.update(messages).set({ status: "failed", toolOutput: result }).where(eq(messages.id, toolMessage.id));
          turnResults.push({ callId: call.id, content: result, isError: true });
        }
        continue;
      }

      try {
        let directToolMedia: AttachmentDTO | null = null;
        const result = call.name === CODESANDBOX_TOOL_NAME
          ? await (async () => {
              const sandboxResult = await runSandboxCommand(session.projectId ?? "", call.input.command, state.sandboxId, preferences.codeSandboxApiKey);
              state.sandboxId = sandboxResult.sandboxId;
              return sandboxResult.output;
            })()
          : call.name === PISTON_TOOL_NAME
            ? await executePistonRun(call.input, signal)
            : MEDIA_MUTATING_TOOL_NAMES.has(call.name)
              ? await (async () => {
                  let mediaConnection = connectionFor(provider);
                  if (call.name === "generate_image" || call.name === "generate_video") {
                    const resolved = await resolveMedia(
                      call.name === "generate_image" ? "image" : "video",
                      provider.id,
                      typeof call.input.model === "string" ? call.input.model : undefined,
                      signal,
                    );
                    if (resolved) mediaConnection = resolved.connection;
                  }
                  const mediaResult = await commitMediaMutation(session.projectId ?? "", call.name, call.input, { connection: mediaConnection, signal });
                  directToolMedia = mediaResult.media ?? null;
                  return mediaResult.text;
                })()
              : call.name === VOICE_TOOL_NAME
                ? await commitVoiceMutation(session.projectId ?? "", call.input, { preferences, signal })
                : call.name === SQL_TOOL_NAME
                  ? await commitSqlQuery(call.input, preferences.sqlConnectionString)
                  : MUTATING_TOOLS.has(call.name)
                    ? await commitMutation(session.projectId ?? "", call.name, call.input)
                    : call.name.startsWith("mcp_")
                      ? await executeConnectorTool(call.name, call.input, signal)
          : call.name === "exa_search"
            ? await executeExaSearch(call.input, signal, preferences.exaApiKey)
            : call.name.startsWith("web_")
              ? await executeWebTool(call.name, call.input, signal)
              : RESEARCH_TOOL_NAMES.has(call.name)
                ? await executeResearchTool(call.name, call.input, { signal, preferences })
                : PUBLIC_API_TOOL_NAMES.has(call.name)
                  ? await executePublicApiTool(call.name, call.input, signal)
                : DATA_TOOL_NAMES.has(call.name)
                  ? await executeDataReadTool(session.projectId ?? "", call.name, call.input)
                  : MEDIA_READ_TOOL_NAMES.has(call.name)
                    ? await executeMediaReadTool(session.projectId ?? "", call.name, call.input, { providerId: provider.id,
                        connection: call.name === "analyze_image" || call.name === "ocr_image"
                          ? await visionConnection(connection, provider, signal)
                          : connection,
                        signal,
                      })
                    : await executeReadTool(session.projectId ?? "", call.name, call.input);
        await db.update(messages).set({ status: "complete", toolOutput: result, ...(directToolMedia ? { attachments: [directToolMedia] } : {}) }).where(eq(messages.id, toolMessage.id));
        turnResults.push({ callId: call.id, content: result });
      } catch (error) {
        const result = safeError(error);
        await db.update(messages).set({ status: "failed", toolOutput: result }).where(eq(messages.id, toolMessage.id));
        turnResults.push({ callId: call.id, content: result, isError: true });
      }
    }

    if (pendingCount > 0) {
      state.pendingResults = turnResults;
      const stoppedBeforeApproval = await stopIfCancelled();
      if (stoppedBeforeApproval) return stoppedBeforeApproval;
      await db
        .update(runs)
        .set({
          status: "awaiting_approval",
          durationMs: Date.now() - run.startedAt.getTime(),
          state: stateJSON(state),
          steps,
          inputTokens,
          outputTokens,
        })
        .where(eq(runs.id, runId));
      await db
        .update(sessions)
        .set({ status: "awaiting_approval", updatedAt: new Date() })
        .where(eq(sessions.id, session.id));
      return { runId, status: "awaiting_approval" };
    }

    appendToolResults(provider.protocol, state.messages, turnResults);
    await db.update(runs).set({ state: stateJSON(state) }).where(eq(runs.id, runId));
  }

  const stoppedAfterLoop = await stopIfCancelled();
  if (stoppedAfterLoop) return stoppedAfterLoop;
  await db.update(runs).set({ state: stateJSON(state), steps, inputTokens, outputTokens }).where(eq(runs.id, runId));
  return failRun(
    runId,
    session.id,
    `Step budget exhausted after ${session.maxSteps} model calls. Increase the session limit or start a focused follow-up.`,
  );
}

export async function startAgentRun(sessionId: string, prompt: string, attachments: AttachmentDTO[] = [], mode: RunMode = "direct") {
  const runMode: RunMode = mode === "fast" || mode === "reasoning" ? mode : "direct";
  const cleanPrompt = prompt.trim();
  if (!cleanPrompt) throw new Error("Enter a task before starting a run.");
  if (cleanPrompt.length > 20_000) throw new Error("Keep a single task under 20,000 characters.");
  const [session] = await db.select().from(sessions).where(eq(sessions.id, sessionId)).limit(1);
  if (!session?.providerId) throw new Error("Connect a provider before starting a run.");
  const [provider] = await db.select().from(providers).where(eq(providers.id, session.providerId)).limit(1);
  if (!provider) throw new Error("The selected provider no longer exists.");
  const [active] = await db
    .select({ id: runs.id, status: runs.status })
    .from(runs)
    .where(and(eq(runs.sessionId, sessionId), sql`${runs.status} in ('running', 'awaiting_approval')`))
    .limit(1);
  if (active) throw new Error(`This session already has a ${active.status.replace("_", " ")} run.`);

  const previous = await db
    .select()
    .from(runs)
    .where(and(eq(runs.sessionId, sessionId), eq(runs.status, "completed"), eq(runs.providerId, provider.id)))
    .orderBy(desc(runs.startedAt))
    .limit(1);
  const preferences = await getAppPreferences();
  const previousMessages = previous[0] && preferences.shareContextHistory
    ? trimHistoricalImages(parseState(previous[0].state).messages)
    : [];
  const safeAttachments = attachments.slice(0, 3).filter((item) => item.mime.startsWith("image/") && item.data.length < 2_800_000);
  const userContent: unknown = safeAttachments.length === 0 ? cleanPrompt : provider.protocol === "anthropic" ? [
    { type: "text", text: cleanPrompt },
    ...safeAttachments.map((item) => ({ type: "image", source: { type: "base64", media_type: item.mime, data: item.data } })),
  ] : [
    { type: "text", text: cleanPrompt },
    ...safeAttachments.map((item) => ({ type: "image_url", image_url: { url: `data:${item.mime};base64,${item.data}` } })),
  ];
  const conversation = [...previousMessages, { role: "user", content: userContent }];

  await addMessage({ sessionId, role: "user", content: cleanPrompt, attachments: safeAttachments.map((item) => ({ ...item })), status: "complete" });
  const [run] = await db
    .insert(runs)
    .values({
      sessionId,
      providerId: provider.id,
      model: provider.model,
      state: stateJSON({ messages: conversation, pendingResults: [], mode: runMode }),
    })
    .returning();
  await db
    .update(sessions)
    .set({
      status: "running",
      title: session.title === "New session" ? cleanPrompt.replace(/\s+/g, " ").slice(0, 64) : session.title,
      model: provider.model,
      updatedAt: new Date(),
    })
    .where(eq(sessions.id, sessionId));
  return driveRun(run.id);
}

export async function resolveRunActions(
  runId: string,
  decisions: Record<string, "approved" | "rejected">,
  sessionId?: string,
) {
  const [run] = await db.select().from(runs).where(eq(runs.id, runId)).limit(1);
  if (!run || run.status !== "awaiting_approval") throw new Error("This run is not waiting for approval.");
  if (sessionId && run.sessionId !== sessionId) throw new Error("That run does not belong to this session.");
  const [session] = await db.select().from(sessions).where(eq(sessions.id, run.sessionId)).limit(1);
  const [provider] = await db.select().from(providers).where(eq(providers.id, run.providerId)).limit(1);
  if (!session || !provider) throw new Error("The session or provider no longer exists.");
  const preferences = await getAppPreferences();
  const pending = await db
    .select()
    .from(toolActions)
    .where(and(eq(toolActions.runId, runId), eq(toolActions.status, "pending")))
    .orderBy(asc(toolActions.createdAt));
  if (!pending.length) throw new Error("No pending mutations were found.");
  for (const action of pending) {
    if (!decisions[action.id]) throw new Error("Approve or reject every pending mutation before continuing.");
  }

  const controller = registerRunController(runId);
  const signal = controller.signal;
  let handedOffToDriveRun = false;
  try {
  const state = parseState(run.state);
  const results = [...state.pendingResults];
  for (const [actionIndex, action] of pending.entries()) {
    if (isRunCancellationRequested(runId, signal)) {
      for (const rest of pending.slice(actionIndex)) {
        const note = "Cancelled by user before this action ran.";
        results.push({ callId: rest.providerCallId, content: note, isError: true });
        await db
          .update(toolActions)
          .set({ status: "rejected", result: note, resolvedAt: new Date() })
          .where(eq(toolActions.id, rest.id));
        if (rest.messageId) {
          await db.update(messages).set({ status: "rejected", toolOutput: note }).where(eq(messages.id, rest.messageId));
        }
      }
      appendToolResults(provider.protocol, state.messages, results);
      state.pendingResults = [];
      await db.update(runs).set({ state: stateJSON(state) }).where(eq(runs.id, runId));
      return cancelRun(runId, session.id, run.startedAt);
    }
    const decision = decisions[action.id];
    let output = "The user rejected this mutation. No files were changed.";
    let status = "rejected";
    let isError = true;
    let toolMedia: AttachmentDTO | null = null;
    if (decision === "approved") {
      try {
        output = action.toolName === CODESANDBOX_TOOL_NAME
          ? await (async () => {
              const result = await runSandboxCommand(session.projectId ?? "", action.input.command, state.sandboxId, preferences.codeSandboxApiKey);
              state.sandboxId = result.sandboxId;
              return result.output;
            })()
          : action.toolName === PISTON_TOOL_NAME
            ? await executePistonRun(action.input, signal)
            : action.toolName.startsWith("mcp_")
            ? await executeConnectorTool(action.toolName, action.input, signal)
            : MEDIA_MUTATING_TOOL_NAMES.has(action.toolName)
              ? await (async () => {
                  let mediaConnection = connectionFor(provider);
                  if (action.toolName === "generate_image" || action.toolName === "generate_video") {
                    const resolved = await resolveMedia(
                      action.toolName === "generate_image" ? "image" : "video",
                      provider.id,
                      typeof action.input.model === "string" ? action.input.model : undefined,
                      signal,
                    );
                    if (resolved) mediaConnection = resolved.connection;
                  }
                  const result = await commitMediaMutation(session.projectId ?? "", action.toolName, action.input, { connection: mediaConnection, signal });
                  if (result.media) toolMedia = result.media;
                  return result.text;
                })()
              : action.toolName === VOICE_TOOL_NAME
                ? await commitVoiceMutation(session.projectId ?? "", action.input, { preferences, signal })
                : action.toolName === SQL_TOOL_NAME
                  ? await commitSqlQuery(action.input, preferences.sqlConnectionString)
                  : await commitMutation(session.projectId ?? "", action.toolName, action.input);
        status = "applied";
        isError = false;
      } catch (error) {
        output = safeError(error);
        status = "failed";
      }
    }
    await db
      .update(toolActions)
      .set({ status, result: output, resolvedAt: new Date() })
      .where(eq(toolActions.id, action.id));
    if (action.messageId) {
      await db
        .update(messages)
        .set({
          status: status === "applied" ? "complete" : status,
          toolOutput: output,
          ...(toolMedia ? { attachments: [toolMedia] } : {}),
        })
        .where(eq(messages.id, action.messageId));
    }
    results.push({ callId: action.providerCallId, content: output, isError });
  }

  state.pendingResults = [];
  appendToolResults(provider.protocol, state.messages, results);
  await db
    .update(runs)
    .set({ status: "running", state: stateJSON(state), error: null })
    .where(eq(runs.id, runId));
  await db.update(sessions).set({ status: "running", updatedAt: new Date() }).where(eq(sessions.id, session.id));
  handedOffToDriveRun = true;
  return await driveRun(runId);
  } finally {
    if (!handedOffToDriveRun) unregisterRunController(runId);
  }
}

/**
 * Re-drive a failed or cancelled run from its saved state.
 *
 * The saved context already contains the original user turn, including any
 * uploaded images, so a retry never duplicates the prompt or drops attachments.
 */
export async function retryRun(runId: string, sessionId: string) {
  const [run] = await db.select().from(runs).where(eq(runs.id, runId)).limit(1);
  if (!run) throw new Error("Run not found.");
  if (run.sessionId !== sessionId) throw new Error("That run does not belong to this session.");
  if (run.status === "running" || run.status === "awaiting_approval") {
    throw new Error("This run is still in progress. Stop it before retrying.");
  }
  if (run.status === "completed") throw new Error("This run already completed. Send a new task instead.");
  const [active] = await db
    .select({ id: runs.id, status: runs.status })
    .from(runs)
    .where(and(eq(runs.sessionId, sessionId), sql`${runs.status} in ('running', 'awaiting_approval')`))
    .limit(1);
  if (active) throw new Error(`This session already has a ${active.status.replace("_", " ")} run.`);
  const state = parseState(run.state);
  if (!state.messages.length) throw new Error("This run saved no context to retry. Send the task again.");
  clearRunCancellation(runId);
  await db
    .update(runs)
    .set({ status: "running", error: null, completedAt: null, durationMs: 0, steps: 0, state: stateJSON(state) })
    .where(eq(runs.id, runId));
  await db.update(sessions).set({ status: "running", updatedAt: new Date() }).where(eq(sessions.id, sessionId));
  return driveRun(runId);
}

export async function createSession(projectId: string | null, providerId?: string) {
  if (projectId) {
    const [project] = await db.select().from(projects).where(eq(projects.id, projectId)).limit(1);
    if (!project) throw new Error("Project not found.");
  }
  let model = "";
  if (providerId) {
    const [provider] = await db.select().from(providers).where(eq(providers.id, providerId)).limit(1);
    if (!provider) throw new Error("Provider not found.");
    model = provider.model;
  }
  const [session] = await db
    .insert(sessions)
    .values({
      projectId,
      providerId: providerId ?? null,
      model,
      systemPrompt: DEFAULT_SYSTEM_PROMPT,
    })
    .returning();
  return session;
}
