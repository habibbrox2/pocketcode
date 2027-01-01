import { describe, expect, it } from "vitest";
import {
  formatThoughtDuration,
  mapToolCallStatus,
  toolCallArgSummary,
  toolCallSummary,
  toolRetryRunId,
} from "@/lib/chat-tool-display";

describe("mapToolCallStatus", () => {
  it("maps in-flight statuses to running", () => {
    expect(mapToolCallStatus("running")).toBe("running");
    expect(mapToolCallStatus("awaiting_approval")).toBe("running");
  });

  it("maps failures to error", () => {
    expect(mapToolCallStatus("failed")).toBe("error");
    expect(mapToolCallStatus("rejected")).toBe("error");
  });

  it("maps everything else to success", () => {
    expect(mapToolCallStatus("completed")).toBe("success");
    expect(mapToolCallStatus("done")).toBe("success");
    expect(mapToolCallStatus("")).toBe("success");
  });
});

describe("toolCallArgSummary", () => {
  it("prefers query/path-style arguments in priority order", () => {
    expect(toolCallArgSummary({ query: "weather in Dhaka", url: "https://x.test" })).toBe("weather in Dhaka");
    expect(toolCallArgSummary({ path: "src/lib/agent.ts", content: "x" })).toBe("src/lib/agent.ts");
    expect(toolCallArgSummary({ prompt: "a poster of Makkah" })).toBe("a poster of Makkah");
  });

  it("flattens whitespace and truncates long values", () => {
    expect(toolCallArgSummary({ query: "line one\n  line   two" })).toBe("line one line two");
    const long = "x".repeat(100);
    const summary = toolCallArgSummary({ prompt: long });
    expect(summary).toHaveLength(64);
    expect(summary?.endsWith("…")).toBe(true);
  });

  it("returns undefined without a usable string argument", () => {
    expect(toolCallArgSummary(null)).toBeUndefined();
    expect(toolCallArgSummary(undefined)).toBeUndefined();
    expect(toolCallArgSummary({})).toBeUndefined();
    expect(toolCallArgSummary({ limit: 5, dryRun: true })).toBeUndefined();
    expect(toolCallArgSummary({ query: "   " })).toBeUndefined();
  });
});

describe("toolCallSummary", () => {
  it("humanizes stored statuses", () => {
    expect(toolCallSummary("awaiting_approval")).toBe("Awaiting approval");
    expect(toolCallSummary("running")).toBe("Running");
    expect(toolCallSummary("")).toBe("Ran");
  });
});

describe("formatThoughtDuration", () => {
  it("formats seconds, minutes, and hours", () => {
    expect(formatThoughtDuration(400)).toBe("Thought for 1s");
    expect(formatThoughtDuration(12_000)).toBe("Thought for 12s");
    expect(formatThoughtDuration(65_000)).toBe("Thought for 1m 5s");
    expect(formatThoughtDuration(120_000)).toBe("Thought for 2m");
    expect(formatThoughtDuration(3_900_000)).toBe("Thought for 1h 5m");
  });

  it("returns null instead of fabricating a duration", () => {
    expect(formatThoughtDuration(0)).toBeNull();
    expect(formatThoughtDuration(null)).toBeNull();
    expect(formatThoughtDuration(undefined)).toBeNull();
    expect(formatThoughtDuration(Number.NaN)).toBeNull();
  });
});

describe("toolRetryRunId", () => {
  const failedRun = { id: "run-1", status: "failed" };

  it("offers retry only on cards from the failed latest run", () => {
    expect(toolRetryRunId({ runId: "run-1" }, failedRun)).toBe("run-1");
    expect(toolRetryRunId({ runId: "run-0" }, failedRun)).toBeNull();
    expect(toolRetryRunId({ runId: null }, failedRun)).toBeNull();
  });

  it("never offers retry for non-failed or missing runs", () => {
    expect(toolRetryRunId({ runId: "run-1" }, { id: "run-1", status: "completed" })).toBeNull();
    expect(toolRetryRunId({ runId: "run-1" }, undefined)).toBeNull();
    expect(toolRetryRunId({ runId: "run-1" }, null)).toBeNull();
  });
});
