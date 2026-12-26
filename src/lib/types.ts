import type { AppPreferences } from "./app-preferences";

export type ProviderProtocol = "anthropic" | "openai" | "elevenlabs";

export type TtsEngine = "native" | "elevenlabs" | "openai" | "azure";

export type ImageGenerationEngine = "gpt-image-1" | "stable-diffusion" | "flux" | "mcp";

export type SpeechRecognitionEngine = "browser" | "capacitor";

export type DoraiRunStatus = "pending" | "running" | "completed" | "failed" | "awaiting_approval" | "cancelled";

export type DoraiRuntimeConfig = {
  defaultProtocol: ProviderProtocol;
  enableSTT: boolean;
  enableTTS: boolean;
  enableAutomation: boolean;
  maxConcurrentRuns: number;
  runTimeoutMs: number;
};

export type DoraiRuntimeStatus = {
  active: boolean;
  runningRuns: number;
  totalCompleted: number;
  totalFailed: number;
  activeSchedules: number;
  availableConnectors: string[];
};

export type AttachmentDTO = {
  name: string;
  mime: string;
  data: string;
  size: number;
};

export type MemoryDTO = {
  id: string;
  content: string;
  source: string;
  createdAt: string;
  updatedAt: string;
};

export type ConnectorToolDTO = {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
  readOnly: boolean;
};

export type ConnectorDTO = {
  id: string;
  name: string;
  description: string;
  url: string;
  category: string;
  hasToken: boolean;
  keyHint: string | null;
  enabled: boolean;
  status: string;
  tools: ConnectorToolDTO[];
  lastError: string | null;
  lastTestedAt: string | null;
};

export type AutomationScheduleDTO = {
  id: string;
  name: string;
  description: string;
  cronExpression: string;
  isActive: boolean;
  projectId: string | null;
  connectorId: string | null;
};

export type TtsOptions = {
  engine: TtsEngine;
  voiceId?: string;
  language?: string;
  pitch?: number;
  rate?: number;
};

export type SttOptions = {
  engine: SpeechRecognitionEngine;
  language?: string;
};

export type ImageGenerationRequest = {
  engine: ImageGenerationEngine;
  prompt: string;
  negativePrompt?: string;
  width?: number;
  height?: number;
  strength?: number; // for image-to-image
  seed?: number;
  referenceImage?: string; // base64 reference image for image-to-image
};

export type McpServerDTO = {
  id: string;
  name: string;
  url: string;
  transport: "http" | "sse" | "stdio" | "ws";
  authToken: string | null;
  headers: Record<string, string>;
  isConnected: boolean;
  lastError: string | null;
  advertisedTools: ConnectorToolDTO[];
  scope: "user" | "project";
};

export type McpTool = {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
  readOnly: boolean;
};

export type ProviderDTO = {
  id: string;
  name: string;
  protocol: ProviderProtocol;
  baseUrl: string;
  model: string;
  hasKey: boolean;
  keyHint: string | null;
  isActive: boolean;
  maxTokens: number;
  temperature: number;
  lastTestStatus: string | null;
  lastTestError: string | null;
  lastTestedAt: string | null;
};

export type FileDTO = {
  id: string;
  projectId: string;
  path: string;
  content: string;
  updatedAt: string;
};

export type ProjectDTO = {
  id: string;
  name: string;
  slug: string;
  rootPath: string;
  description: string;
  isPinned: boolean;
  files: FileDTO[];
};

export type MessageDTO = {
  id: string;
  sessionId: string;
  runId: string | null;
  role: "user" | "assistant" | "tool";
  content: string;
  toolName: string | null;
  providerCallId: string | null;
  toolInput: Record<string, unknown> | null;
  toolOutput: string | null;
  attachments?: AttachmentDTO[];
  status: string;
  sequence: number;
  createdAt: string;
};

export type RunDTO = {
  id: string;
  sessionId: string;
  status: string;
  model: string;
  steps: number;
  inputTokens: number;
  outputTokens: number;
  durationMs: number;
  error: string | null;
  startedAt: string;
  completedAt: string | null;
};

export type ToolActionDTO = {
  id: string;
  runId: string;
  sessionId: string;
  messageId: string | null;
  providerCallId: string;
  toolName: string;
  input: Record<string, unknown>;
  path: string | null;
  diff: string;
  status: string;
  result: string | null;
  createdAt: string;
};

export type SessionDTO = {
  id: string;
  projectId: string;
  providerId: string | null;
  title: string;
  model: string;
  systemPrompt: string;
  maxSteps: number;
  status: string;
  createdAt: string;
  updatedAt: string;
  messages?: MessageDTO[];
  runs?: RunDTO[];
  pendingActions?: ToolActionDTO[];
};

export type BootstrapDTO = {
  providers: ProviderDTO[];
  projects: ProjectDTO[];
  sessions: SessionDTO[];
  activeSession: SessionDTO | null;
  preferences: AppPreferences;
  memories: MemoryDTO[];
  connectors: ConnectorDTO[];
  automationSchedules: AutomationScheduleDTO[];
  integrations: {
    codeSandboxConfigured: boolean;
  };
};

export type ProviderInput = {
  name: string;
  protocol: ProviderProtocol;
  baseUrl: string;
  model: string;
  apiKey?: string;
  maxTokens?: number;
  temperature?: number;
};
