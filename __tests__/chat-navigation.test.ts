import { describe, expect, it } from "vitest";
import { filterSessions, groupSessionsByRecency, isFreshEmptySession } from "@/lib/chat-navigation";
import type { SessionDTO } from "@/lib/types";

function session(partial: Partial<SessionDTO>): SessionDTO {
  return {
    id: "s1", projectId: "p1", providerId: null, title: "Chat", model: "agnes-3.1-flash",
    systemPrompt: "", maxSteps: 10, status: "idle",
    createdAt: "2027-01-01T00:00:00.000Z", updatedAt: "2027-01-01T00:00:00.000Z",
    ...partial,
  };
}

describe("filterSessions", () => {
  const sessions = [
    session({ id: "1", title: "Makkah hotel ad", model: "agnes-3.1-flash" }),
    session({ id: "2", title: "Fix parser bug", model: "claude-sonnet" }),
    session({ id: "3", title: "Weather research", model: "gpt-5" }),
  ];

  it("returns all sessions for an empty query", () => {
    expect(filterSessions(sessions, "")).toHaveLength(3);
    expect(filterSessions(sessions, "  ")).toHaveLength(3);
  });

  it("matches title and model case-insensitively", () => {
    expect(filterSessions(sessions, "MAKKAH").map((s) => s.id)).toEqual(["1"]);
    expect(filterSessions(sessions, "Claude").map((s) => s.id)).toEqual(["2"]);
    expect(filterSessions(sessions, "gpt-5").map((s) => s.id)).toEqual(["3"]);
  });

  it("returns nothing when nothing matches", () => {
    expect(filterSessions(sessions, "zzz")).toEqual([]);
  });
});

describe("groupSessionsByRecency", () => {
  const now = new Date(2027, 0, 8, 12, 0, 0); // Jan 8, noon local

  it("buckets into Today / Previous 7 days / Older and omits empty groups", () => {
    const groups = groupSessionsByRecency([
      session({ id: "today", updatedAt: new Date(2027, 0, 8, 1, 0).toISOString() }),
      session({ id: "week", updatedAt: new Date(2027, 0, 3, 9, 0).toISOString() }),
      session({ id: "old", updatedAt: new Date(2026, 11, 1, 9, 0).toISOString() }),
      session({ id: "bad-date", updatedAt: "not-a-date" }),
    ], now);
    expect(groups.map((g) => g.label)).toEqual(["Today", "Previous 7 days", "Older"]);
    expect(groups[0].items.map((s) => s.id)).toEqual(["today"]);
    expect(groups[1].items.map((s) => s.id)).toEqual(["week"]);
    expect(groups[2].items.map((s) => s.id)).toEqual(["old", "bad-date"]);
  });

  it("preserves input order inside a group", () => {
    const groups = groupSessionsByRecency([
      session({ id: "b", updatedAt: new Date(2027, 0, 8, 2, 0).toISOString() }),
      session({ id: "a", updatedAt: new Date(2027, 0, 8, 3, 0).toISOString() }),
    ], now);
    expect(groups).toHaveLength(1);
    expect(groups[0].items.map((s) => s.id)).toEqual(["b", "a"]);
  });

  it("returns no groups for no sessions", () => {
    expect(groupSessionsByRecency([], now)).toEqual([]);
  });
});

describe("isFreshEmptySession", () => {
  it("is true only for idle sessions without messages", () => {
    expect(isFreshEmptySession({ status: "idle", messages: [] })).toBe(true);
    expect(isFreshEmptySession({ status: "idle", messages: undefined })).toBe(true);
    expect(isFreshEmptySession({ status: "idle", messages: [{ id: "m1" } as never] })).toBe(false);
    expect(isFreshEmptySession({ status: "running", messages: [] })).toBe(false);
    expect(isFreshEmptySession(null)).toBe(false);
    expect(isFreshEmptySession(undefined)).toBe(false);
  });
});
