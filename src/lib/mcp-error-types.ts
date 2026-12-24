/**
 * Error Tracker MCP Types
 * 
 * Types for connecting to error tracking services (Sentry, etc.) via MCP.
 */

export type SentryErrorEvent = {
  event_id: string;
  message: string;
  timestamp: string;
  level: "debug" | "info" | "warning" | "error" | "fatal";
  logger: string;
  stacktrace?: {
    frames: Array<{
      filename: string;
      lineno: number;
      func: string;
      abs_path: string;
      context_line: string;
    }>;
    frames_seen: number;
  };
  culprit?: string;
  tags?: Record<string, string>;
  release?: string;
  user?: {
    id: string;
    username?: string;
    email?: string;
  };
};

export type SentryProject = {
  id: string;
  name: string;
  slug: string;
  errors_accepted: number;
  factors: Array<{
    id: string;
    type: string;
    count: number;
    alerts: boolean;
  }>;
};

export type SentryErrorSummary = {
  event_id: string;
  message: string;
  first_seen: string;
  last_seen: string;
  status: "unresolved" | "resolved" | "ignored";
  count: number;
  culprit: string;
  level: string;
  logger: string;
};

/**
 * Error tracker MCP server configuration
 */
export type ErrorTrackerConfig = {
  name: string;
  dsn: string; // Sentry DSN or similar endpoint
  transport: "http" | "sse";
  organization?: string;
  project?: string;
  tags?: Record<string, string>;
};

/**
 * MCP tool definitions for error tracker
 */
export type ErrorTrackerTool = {
  name: string;
  description: string;
  inputSchema: {
    type: "object";
    properties: {
      eventId?: string;
      query?: string;
      level?: string;
      since?: string;
      until?: string;
      project?: string;
      limit?: number;
    };
    required?: string[];
    additionalProperties: false;
  };
  readOnly: boolean;
};