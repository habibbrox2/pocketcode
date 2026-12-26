import type {
  messages,
  projectFiles,
  projects,
  providers,
  runs,
  sessions,
  toolActions,
  automationSchedules,
} from "@/db/schema";
import type {
  AutomationScheduleDTO,
  FileDTO,
  MessageDTO,
  ProjectDTO,
  ProviderDTO,
  RunDTO,
  SessionDTO,
  ToolActionDTO,
} from "./types";

export function providerDTO(row: typeof providers.$inferSelect): ProviderDTO {
  return {
    id: row.id,
    name: row.name,
    protocol: row.protocol === "anthropic" ? "anthropic" : "openai",
    baseUrl: row.baseUrl,
    model: row.model,
    hasKey: Boolean(row.apiKeyEncrypted),
    keyHint: row.keyHint,
    isActive: row.isActive,
    maxTokens: row.maxTokens,
    temperature: row.temperature,
    lastTestStatus: row.lastTestStatus,
    lastTestError: row.lastTestError,
    lastTestedAt: row.lastTestedAt?.toISOString() ?? null,
  };
}

export function fileDTO(row: typeof projectFiles.$inferSelect): FileDTO {
  return {
    id: row.id,
    projectId: row.projectId,
    path: row.path,
    content: row.content,
    updatedAt: row.updatedAt.toISOString(),
  };
}

export function projectDTO(
  row: typeof projects.$inferSelect,
  files: Array<typeof projectFiles.$inferSelect>,
): ProjectDTO {
  return {
    id: row.id,
    name: row.name,
    slug: row.slug,
    rootPath: row.rootPath,
    description: row.description,
    isPinned: row.isPinned,
    files: files.map(fileDTO),
  };
}

export function messageDTO(row: typeof messages.$inferSelect): MessageDTO {
  return {
    id: row.id,
    sessionId: row.sessionId,
    runId: row.runId,
    role: row.role === "user" || row.role === "assistant" ? row.role : "tool",
    content: row.content,
    toolName: row.toolName,
    providerCallId: row.providerCallId,
    toolInput: row.toolInput ?? null,
    toolOutput: row.toolOutput,
    attachments: row.attachments?.map((item) => ({
      name: String(item.name ?? "attachment"),
      mime: String(item.mime ?? "application/octet-stream"),
      data: String(item.data ?? ""),
      size: Number(item.size ?? 0),
    })),
    status: row.status,
    sequence: row.sequence,
    createdAt: row.createdAt.toISOString(),
  };
}

export function runDTO(row: typeof runs.$inferSelect): RunDTO {
  return {
    id: row.id,
    sessionId: row.sessionId,
    status: row.status,
    model: row.model,
    steps: row.steps,
    inputTokens: row.inputTokens,
    outputTokens: row.outputTokens,
    durationMs: row.durationMs,
    error: row.error,
    startedAt: row.startedAt.toISOString(),
    completedAt: row.completedAt?.toISOString() ?? null,
  };
}

export function actionDTO(row: typeof toolActions.$inferSelect): ToolActionDTO {
  return {
    id: row.id,
    runId: row.runId,
    sessionId: row.sessionId,
    messageId: row.messageId,
    providerCallId: row.providerCallId,
    toolName: row.toolName,
    input: row.input,
    path: row.path,
    diff: row.diff,
    status: row.status,
    result: row.result,
    createdAt: row.createdAt.toISOString(),
  };
}

export function sessionDTO(
  row: typeof sessions.$inferSelect,
  extras: Partial<Pick<SessionDTO, "messages" | "runs" | "pendingActions">> = {},
): SessionDTO {
  return {
    id: row.id,
    projectId: row.projectId,
    providerId: row.providerId,
    title: row.title,
    model: row.model,
    systemPrompt: row.systemPrompt,
    maxSteps: row.maxSteps,
    status: row.status,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
    ...extras,
  };
}

export function automationDTO(row: typeof automationSchedules.$inferSelect): AutomationScheduleDTO {
  return {
    id: row.id,
    name: row.name,
    description: row.description,
    cronExpression: row.cronExpression,
    isActive: row.isActive,
    projectId: row.projectId ?? null,
    connectorId: row.connectorId ?? null,
  };
}
