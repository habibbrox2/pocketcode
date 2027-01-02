import { describe, expect, it } from "vitest";
import {
  DEFAULT_PROJECT_DESCRIPTION,
  DEFAULT_PROJECT_NAME,
  DEFAULT_PROJECT_STORAGE_KEY,
  isStandaloneChatMode,
  shouldAutoCreateDefaultProject,
} from "../src/lib/default-project";

describe("default project auto-creation", () => {
  it("creates when the project list is empty and not yet attempted", () => {
    expect(shouldAutoCreateDefaultProject(0, false)).toBe(true);
  });

  it("does not create when projects exist or an attempt already happened", () => {
    expect(shouldAutoCreateDefaultProject(1, false)).toBe(false);
    expect(shouldAutoCreateDefaultProject(3, false)).toBe(false);
    expect(shouldAutoCreateDefaultProject(0, true)).toBe(false);
  });

  it("has a sane default name and description", () => {
    expect(DEFAULT_PROJECT_NAME.trim().length).toBeGreaterThan(0);
    expect(DEFAULT_PROJECT_NAME.length).toBeLessThanOrEqual(80);
    expect(DEFAULT_PROJECT_DESCRIPTION.length).toBeGreaterThan(20);
  });
});

describe("standalone chatbot mode", () => {
  const only = (id: string) => [{ id }];

  it("is on when the auto-created default project is the only project", () => {
    expect(isStandaloneChatMode(only("default-1"), "default-1")).toBe(true);
  });

  it("is off once a real project exists alongside the default", () => {
    expect(isStandaloneChatMode([{ id: "default-1" }, { id: "real-1" }], "default-1")).toBe(false);
  });

  it("is off without a remembered default id (manually created projects)", () => {
    expect(isStandaloneChatMode(only("mine"), null)).toBe(false);
    expect(isStandaloneChatMode(only("mine"), "someone-else")).toBe(false);
  });

  it("is off when no projects exist (still auto-creating)", () => {
    expect(isStandaloneChatMode([], "default-1")).toBe(false);
  });

  it("has a stable storage key", () => {
    expect(DEFAULT_PROJECT_STORAGE_KEY).toBe("pocketcode.defaultProjectId");
  });
});
