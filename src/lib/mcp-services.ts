/**
 * Model Context Protocol (MCP) Server Discovery and Management
 * 
 * Provides functions for discovering, connecting to, and interacting with
 * MCP servers from within Pocket Code.
 */

import { apiFetch, parseApiResponse, getApiBase, apiUrl } from "./api-client";
import type { ErrorTrackerTool, ErrorTrackerConfig, SentryErrorEvent, SentryErrorSummary } from "./mcp-error-types";
import type { ConnectorToolDTO } from "./types";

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

/**
 * List tools available from an MCP server
 * @param serverId The MCP server ID
 * @returns Array of advertised tools
 */
export async function mcpListTools(serverId: string): Promise<McpTool[]> {
  const base = getApiBase();
  if (!base) throw new Error("No server configured.");
  const response = await fetch(apiUrl(`/api/mcp/${serverId}/tools`), {
    method: "GET",
    headers: { accept: "application/json" },
    cache: "no-store",
  });
  return parseApiResponse<McpTool[]>(response);
}

/**
 * Call a tool on an MCP server
 * @param serverId The MCP server ID
 * @param toolName The tool name to call
 * @param input The tool input parameters
 * @returns The tool result
 */
export async function mcpCallTool(serverId: string, toolName: string, input: Record<string, unknown>): Promise<any> {
  const base = getApiBase();
  if (!base) throw new Error("No server configured.");
  const response = await fetch(apiUrl(`/api/mcp/${serverId}/tools/${toolName}`), {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(input),
    cache: "no-store",
  });
  return parseApiResponse(response);
}

/**
 * Get MCP server status and configuration
 * @param serverId The MCP server ID
 * @returns Server DTO with status and configuration
 */
export async function mcpGetServer(serverId: string): Promise<McpServerDTO> {
  const base = getApiBase();
  if (!base) throw new Error("No server configured.");
  const response = await fetch(apiUrl(`/api/mcp/${serverId}`), {
    method: "GET",
    headers: { accept: "application/json" },
    cache: "no-store",
  });
  return parseApiResponse<McpServerDTO>(response);
}

/**
 * Add a new MCP server configuration
 * @param server MCP server configuration
 * @returns Created server DTO
 */
export async function mcpAddServer(server: { 
  id: string; 
  name: string; 
  url: string; 
  transport: string; 
  authToken?: string; 
  headers?: Record<string, string> 
}): Promise<McpServerDTO> {
  const base = getApiBase();
  if (!base) throw new Error("No server configured.");
  const response = await fetch(apiUrl("/api/mcp"), {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(server),
    cache: "no-store",
  });
  return parseApiResponse<McpServerDTO>(response);
}

/**
 * Remove an MCP server configuration
 * @param serverId The MCP server ID to remove
 */
export async function mcpRemoveServer(serverId: string): Promise<void> {
  const base = getApiBase();
  if (!base) throw new Error("No server configured.");
  await fetch(apiUrl(`/api/mcp/${serverId}`), {
    method: "DELETE",
    headers: { accept: "application/json" },
    cache: "no-store",
  });
}

/**
 * List recent errors from the error tracker
 * @param serverId The MCP server ID
 * @param options Query options (since, until, level, limit)
 * @returns Array of error events
 */
export async function mcpListErrors(serverId: string, options?: { 
  since?: string; 
  until?: string; 
  level?: string; 
  limit?: number 
 }): Promise<SentryErrorEvent[]> {
  const base = getApiBase();
  if (!base) throw new Error("No server configured.");
  const params = new URLSearchParams();
  if (options?.since) params.append("since", options.since);
  if (options?.until) params.append("until", options.until);
  if (options?.level) params.append("level", options.level);
  if (options?.limit) params.append("limit", String(options.limit));
  
  const response = await fetch(`${apiUrl(`/api/mcp/${serverId}/errors`)}${params.toString() ? `?${params.toString()}` : ""}`, {
    method: "GET",
    headers: { accept: "application/json" },
    cache: "no-store",
  });
  return parseApiResponse<SentryErrorEvent[]>(response);
}

/**
 * Get a specific error event by event ID
 * @param serverId The MCP server ID
 * @param eventId The error event ID
 * @returns The error event details
 */
export async function mcpGetErrorEvent(serverId: string, eventId: string): Promise<SentryErrorEvent> {
  const base = getApiBase();
  if (!base) throw new Error("No server configured.");
  const response = await fetch(apiUrl(`/api/mcp/${serverId}/events/${eventId}`), {
    method: "GET",
    headers: { accept: "application/json" },
    cache: "no-store",
  });
  return parseApiResponse<SentryErrorEvent>(response);
}

/**
 * Search for errors with a query
 * @param serverId The MCP server ID
 * @param query Search query (message, culprit, tags)
 * @param options Additional options
 * @returns Matching error events
 */
export async function mcpSearchErrors(serverId: string, query: string, options?: { 
  level?: string; 
  since?: string; 
  until?: string; 
  limit?: number 
 }): Promise<SentryErrorEvent[]> {
  const base = getApiBase();
  if (!base) throw new Error("No server configured.");
  const params = new URLSearchParams();
  params.append("query", query);
  if (options?.level) params.append("level", options.level);
  if (options?.since) params.append("since", options.since);
  if (options?.until) params.append("until", options.until);
  if (options?.limit) params.append("limit", String(options.limit));
  
  const response = await fetch(`${apiUrl(`/api/mcp/${serverId}/events/search`)}${params.toString() ? `?${params.toString()}` : ""}`, {
    method: "GET",
    headers: { accept: "application/json" },
    cache: "no-store",
  });
  return parseApiResponse<SentryErrorEvent[]>(response);
}

/**
 * Get error summaries grouped by project
 * @param serverId The MCP server ID
 * @param options Query options
 * @returns Error summaries grouped by project
 */
export async function mcpListErrorSummaries(serverId: string, options?: { 
  since?: string; 
  until?: string; 
  limit?: number 
 }): Promise<SentryErrorSummary[]> {
  const base = getApiBase();
  if (!base) throw new Error("No server configured.");
  const params = new URLSearchParams();
  if (options?.since) params.append("since", options.since);
  if (options?.until) params.append("until", options.until);
  if (options?.limit) params.append("limit", String(options.limit));
  
  const response = await fetch(`${apiUrl(`/api/mcp/${serverId}/summaries`)}${params.toString() ? `?${params.toString()}` : ""}`, {
    method: "GET",
    headers: { accept: "application/json" },
    cache: "no-store",
  });
  return parseApiResponse<SentryErrorSummary[]>(response);
}

/**
 * Get projects associated with the error tracker
 * @param serverId The MCP server ID
 * @returns List of projects
 */
export async function mcpListProjects(serverId: string): Promise<{ id: string; name: string; slug: string }[]> {
  const base = getApiBase();
  if (!base) throw new Error("No server configured.");
  const response = await fetch(apiUrl(`/api/mcp/${serverId}/projects`), {
    method: "GET",
    headers: { accept: "application/json" },
    cache: "no-store",
  });
  return parseApiResponse<{ id: string; name: string; slug: string }[]>(response);
}

/**
 * Add a new error tracker configuration
 * @param config Error tracker configuration (Sentry DSN, etc.)
 * @returns Created configuration
 */
export async function mcpAddErrorTracker(config: ErrorTrackerConfig): Promise<McpServerDTO> {
  const base = getApiBase();
  if (!base) throw new Error("No server configured.");
  const response = await fetch(apiUrl("/api/mcp/errortracker"), {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(config),
    cache: "no-store",
  });
  return parseApiResponse<McpServerDTO>(response);
}

/**
 * Remove an error tracker configuration
 * @param serverId The MCP server ID to remove
 */
export async function mcpRemoveErrorTracker(serverId: string): Promise<void> {
  const base = getApiBase();
  if (!base) throw new Error("No server configured.");
  await fetch(apiUrl(`/api/mcp/errortracker/${serverId}`), {
    method: "DELETE",
    headers: { accept: "application/json" },
    cache: "no-store",
  });
}

/**
 * Get available error tracker tools
 * @param serverId The MCP server ID
 * @returns Array of error tracker tools
 */
export async function mcpListErrorTools(serverId: string): Promise<ErrorTrackerTool[]> {
  const base = getApiBase();
  if (!base) throw new Error("No server configured.");
  const response = await fetch(apiUrl(`/api/mcp/${serverId}/errortools`), {
    method: "GET",
    headers: { accept: "application/json" },
    cache: "no-store",
  });
  return parseApiResponse<ErrorTrackerTool[]>(response);
}