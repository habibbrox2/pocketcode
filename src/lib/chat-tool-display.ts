/**
 * Pure display mapping for tool messages in the chat view.
 *
 * The chat UI renders tool executions with the affectUI ToolCallCard,
 * whose status vocabulary is only running | success | error, while the
 * stored MessageDTO status is free-form ("running", "awaiting_approval",
 * "failed", "rejected", "completed", …). These helpers keep that mapping
 * (and the related duration/retry derivations) testable outside the
 * component tree.
 */

export type ToolCallDisplayStatus = "running" | "success" | "error";

export function mapToolCallStatus(status: string): ToolCallDisplayStatus {
  if (status === "failed" || status === "rejected") return "error";
  // Awaiting approval is still in flight from the viewer's perspective:
  // the run is paused mid-step, not finished (and not failed).
  if (status === "running" || status === "awaiting_approval") return "running";
  return "success";
}

const ARG_SUMMARY_KEYS = ["query", "path", "file", "filename", "fileName", "name", "url", "prompt", "command", "pattern", "text", "input"] as const;

/**
 * Short human summary from a tool call's arguments — its query, path,
 * prompt, … — so the card header reads e.g. "generate_image · a poster
 * of Makkah at dawn" instead of duplicating the status word ("Failed")
 * that the card already shows on its right-hand side.
 */
export function toolCallArgSummary(toolInput: Record<string, unknown> | null | undefined): string | undefined {
  if (!toolInput) return undefined;
  for (const key of ARG_SUMMARY_KEYS) {
    const value = toolInput[key];
    if (typeof value === "string" && value.trim()) {
      const flat = value.replace(/\s+/g, " ").trim();
      return flat.length > 64 ? flat.slice(0, 63).trimEnd() + "…" : flat;
    }
  }
  return undefined;
}

/** Human summary for a tool card, e.g. "awaiting_approval" → "Awaiting approval". */
export function toolCallSummary(status: string): string {
  const words = status.replaceAll("_", " ").trim();
  return words ? words.charAt(0).toUpperCase() + words.slice(1) : "Ran";
}

/**
 * "Thought for 12s" style label for the finished thinking pill.
 * Returns null for missing/non-positive durations so callers can skip
 * rendering instead of showing a fabricated "1s".
 */
export function formatThoughtDuration(durationMs: number | null | undefined): string | null {
  if (durationMs == null || !Number.isFinite(durationMs) || durationMs <= 0) return null;
  const totalSeconds = Math.max(1, Math.round(durationMs / 1000));
  if (totalSeconds < 60) return `Thought for ${totalSeconds}s`;
  const minutes = Math.floor(totalSeconds / 60);
  const seconds = totalSeconds % 60;
  if (minutes < 60) return seconds ? `Thought for ${minutes}m ${seconds}s` : `Thought for ${minutes}m`;
  const hours = Math.floor(minutes / 60);
  return `Thought for ${hours}h ${minutes % 60}m`;
}

/**
 * Run id whose retry button a failed tool card should offer, or null.
 * Retrying re-runs the whole original prompt of that run (see the
 * /api/agent/retry endpoint), so it is only offered on cards belonging
 * to the latest run when that run actually failed.
 */
export function toolRetryRunId(
  message: { runId: string | null },
  latestRun: { id: string; status: string } | undefined | null,
): string | null {
  if (!latestRun || latestRun.status !== "failed") return null;
  return message.runId && message.runId === latestRun.id ? latestRun.id : null;
}
