import { describe, expect, it } from "vitest";
import { STANDALONE_EMPTY_PROJECT, isStandaloneChatSession } from "../src/lib/standalone-chat";
import type { SessionDTO } from "../src/lib/types";

const session = (projectId: string | null) => ({ projectId }) as SessionDTO;

describe("standalone (project-less) chat sessions", () => {
  it("is standalone when the session has no project and no projects exist", () => {
    expect(isStandaloneChatSession(session(null), [])).toBe(true);
  });

  it("is not standalone for project sessions", () => {
    expect(isStandaloneChatSession(session("project-1"), [])).toBe(false);
    expect(isStandaloneChatSession(session("project-1"), [{ id: "project-1" }])).toBe(false);
  });

  it("is not standalone once real projects exist", () => {
    expect(isStandaloneChatSession(session(null), [{ id: "project-1" }])).toBe(false);
  });

  it("is not standalone without a session", () => {
    expect(isStandaloneChatSession(null, [])).toBe(false);
    expect(isStandaloneChatSession(undefined, [])).toBe(false);
  });

  it("exposes an empty placeholder project for the chatbot UI", () => {
    expect(STANDALONE_EMPTY_PROJECT.id).toBe("");
    expect(STANDALONE_EMPTY_PROJECT.files).toEqual([]);
  });
});
