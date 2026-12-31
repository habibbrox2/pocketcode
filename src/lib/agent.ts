import { and, asc, desc, eq, sql } from "drizzle-orm";
import { db } from "@/db";
import { messages, providers, runs, sessions, toolActions } from "@/db/schema";
import { callProvider, type ChatMode, type ProviderConnection } from "./provider";
import type { AttachmentDTO } from "./types";
import { decryptSecret } from "./secrets";
import { connectorProviderTools, connectorToolInfo, executeConnectorTool } from "./connectors";
import { executeWebTool, WEB_TOOLS } from "./web-tools";
import { getAppPreferences } from "./preferences-store";
import { trimHistoricalImages } from "./chat-context";
import { memories } from "@/db/schema";
import {
  commitMutation,
  DEFAULT_SYSTEM_PROMPT,
  executeReadTool,
  HARNESS_TOOLS,
  MUTATING_TOOLS,
  previewMutation,
} from "./harness-tools";
import {
  CODESANDBOX_TOOL_NAME,
  codeSandboxTool,
  isCodeSandboxConfigured,
  releaseSandbox,
  runSandboxCommand,
  sandboxCommandPreview,
} from "./codesandbox-sandbox";

type RawMessage = Record<string, unknown>;
type TurnResult = { callId: string; content: string; isError?: boolean };
type RunState = { messages: RawMessage[]; pendingResults: TurnResult[]; sandboxId?: string; mode?: ChatMode };

function parseState(value: Record<string, unknown> | null): RunState {
  const rawMessages = value?.messages;
  const rawResults = value?.pendingResults;
  return {
    messages: Array.isArray(rawMessages) ? (rawMessages as RawMessage[]) : [],
    pendingResults: Array.isArray(rawResults) ? (rawResults as TurnResult[]) : [],
    ...(typeof value?.sandboxId === "string" && value.sandboxId ? { sandboxId: value.sandboxId } : {}),
    ...(value?.mode === "reasoning" || value?.mode === "fast" ? { mode: value.mode as ChatMode } : {}),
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

export async function driveRun(runId: string): Promise<{ runId: string; status: string }> {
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
  const codeSandboxEnabled = preferences.codeSandbox && isCodeSandboxConfigured();
  const sandboxNote = codeSandboxEnabled
    ? "\n\nCodeSandbox sandbox availability:\n- Use sandbox_run_command to run real shell commands and code in an isolated CodeSandbox VM with the current project files synced. Every command requires explicit user approval.\n- Sandbox-only file changes are ephemeral and do not modify saved project files. Use write_file, patch_file, and delete_file for durable edits."
    : "";
  const systemPrompt = `${session.systemPrompt || DEFAULT_SYSTEM_PROMPT}${personalization ? `\n\n${personalization}` : ""}${sandboxNote}`;
  const remoteTools = preferences.networkEgress && preferences.connectorDiscovery ? await connectorProviderTools() : [];
  const webTools = preferences.networkEgress && preferences.webSearch && preferences.toolAccess !== "on_demand" ? WEB_TOOLS : [];
  const fileTools = HARNESS_TOOLS.filter((tool) => preferences.fileTools || !MUTATING_TOOLS.has(tool.name));
  const availableTools = [...fileTools, ...(codeSandboxEnabled ? [codeSandboxTool()] : []), ...webTools, ...remoteTools];
  const state = parseState(run.state);
  let steps = run.steps;
  let inputTokens = run.inputTokens;
  let outputTokens = run.outputTokens;

  while (steps < session.maxSteps) {
    let reply;
    try {
      reply = await callProvider(connection, {
        system: systemPrompt,
        messages: state.messages,
        tools: availableTools,
        retries: preferences.providerRetry ? 1 : 0,
        mode: state.mode,
        maxTokens: state.mode === "reasoning"
          ? Math.min(64_000, Math.max(connection.maxTokens * 2, 8192))
          : connection.maxTokens,
      });
    } catch (error) {
      await db.update(runs).set({ state: stateJSON(state) }).where(eq(runs.id, runId));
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
    for (const call of reply.calls) {
      const remoteInfo = call.name.startsWith("mcp_") ? await connectorToolInfo(call.name) : null;
      const remoteNeedsApproval = Boolean(remoteInfo && !remoteInfo.tool.readOnly);
      const isSandboxCall = call.name === CODESANDBOX_TOOL_NAME;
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
        const result = "The CodeSandbox sandbox tool is disabled. Enable it in Capabilities and set CSB_API_KEY on the backend.";
        await db.update(messages).set({ status: "failed", toolOutput: result }).where(eq(messages.id, toolMessage.id));
        turnResults.push({ callId: call.id, content: result, isError: true });
        continue;
      }

      if (MUTATING_TOOLS.has(call.name) || remoteNeedsApproval || isSandboxCall) {
        try {
          const preview = isSandboxCall
            ? { path: null, diff: sandboxCommandPreview(call.input.command) }
            : remoteNeedsApproval
              ? { path: null, diff: `Remote MCP mutation: ${call.name}\n${JSON.stringify(call.input, null, 2)}` }
              : await previewMutation(session.projectId, call.name, call.input);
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
        const result = call.name.startsWith("mcp_")
          ? await executeConnectorTool(call.name, call.input)
          : call.name.startsWith("web_")
            ? await executeWebTool(call.name, call.input)
            : await executeReadTool(session.projectId, call.name, call.input);
        await db.update(messages).set({ status: "complete", toolOutput: result }).where(eq(messages.id, toolMessage.id));
        turnResults.push({ callId: call.id, content: result });
      } catch (error) {
        const result = safeError(error);
        await db.update(messages).set({ status: "failed", toolOutput: result }).where(eq(messages.id, toolMessage.id));
        turnResults.push({ callId: call.id, content: result, isError: true });
      }
    }

    if (pendingCount > 0) {
      state.pendingResults = turnResults;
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

  await db.update(runs).set({ state: stateJSON(state), steps, inputTokens, outputTokens }).where(eq(runs.id, runId));
  return failRun(
    runId,
    session.id,
    `Step budget exhausted after ${session.maxSteps} model calls. Increase the session limit or start a focused follow-up.`,
  );
}

export async function startAgentRun(sessionId: string, prompt: string, attachments: AttachmentDTO[] = [], mode: ChatMode = "fast") {
  const runMode: ChatMode = mode === "reasoning" ? "reasoning" : "fast";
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
) {
  const [run] = await db.select().from(runs).where(eq(runs.id, runId)).limit(1);
  if (!run || run.status !== "awaiting_approval") throw new Error("This run is not waiting for approval.");
  const [session] = await db.select().from(sessions).where(eq(sessions.id, run.sessionId)).limit(1);
  const [provider] = await db.select().from(providers).where(eq(providers.id, run.providerId)).limit(1);
  if (!session || !provider) throw new Error("The session or provider no longer exists.");
  const pending = await db
    .select()
    .from(toolActions)
    .where(and(eq(toolActions.runId, runId), eq(toolActions.status, "pending")))
    .orderBy(asc(toolActions.createdAt));
  if (!pending.length) throw new Error("No pending mutations were found.");
  for (const action of pending) {
    if (!decisions[action.id]) throw new Error("Approve or reject every pending mutation before continuing.");
  }

  const state = parseState(run.state);
  const results = [...state.pendingResults];
  for (const action of pending) {
    const decision = decisions[action.id];
    let output = "The user rejected this mutation. No files were changed.";
    let status = "rejected";
    let isError = true;
    if (decision === "approved") {
      try {
        output = action.toolName === CODESANDBOX_TOOL_NAME
          ? await (async () => {
              const result = await runSandboxCommand(session.projectId, action.input.command, state.sandboxId);
              state.sandboxId = result.sandboxId;
              return result.output;
            })()
          : action.toolName.startsWith("mcp_")
            ? await executeConnectorTool(action.toolName, action.input)
            : await commitMutation(session.projectId, action.toolName, action.input);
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
        .set({ status: status === "applied" ? "complete" : status, toolOutput: output })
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
  return driveRun(runId);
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
  await db
    .update(runs)
    .set({ status: "running", error: null, completedAt: null, durationMs: 0, state: stateJSON(state) })
    .where(eq(runs.id, runId));
  await db.update(sessions).set({ status: "running", updatedAt: new Date() }).where(eq(sessions.id, sessionId));
  return driveRun(runId);
}

export async function createSession(projectId: string, providerId?: string) {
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
