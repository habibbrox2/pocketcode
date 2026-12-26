import { describe, expect, it } from "vitest";
import { hasActiveRunInWorkspace, nextBackupStep } from "@/lib/device-backup-flow";

describe("backup flow decisions", () => {
  it("asks for a new passphrase when the folder has no backup", () => {
    expect(nextBackupStep("setup", false)).toBe("passphrase-new");
    expect(nextBackupStep("restore", false)).toBe("error-no-backup");
  });
  it("never overwrites an existing backup implicitly", () => {
    expect(nextBackupStep("setup", true)).toBe("choose-existing");
    expect(nextBackupStep("restore", true)).toBe("passphrase-restore");
  });
});

describe("active run detection for backup actions", () => {
  it("treats running and awaiting-approval sessions as active", () => {
    expect(
      hasActiveRunInWorkspace({
        sessions: [{ status: "running" }],
        activeSession: { status: "idle" },
      }),
    ).toBe(true);
    expect(
      hasActiveRunInWorkspace({
        sessions: [{ status: "idle" }, { status: "awaiting_approval" }],
        activeSession: { status: "idle" },
      }),
    ).toBe(true);
    expect(
      hasActiveRunInWorkspace({
        sessions: [],
        activeSession: { status: "awaiting_approval" },
      }),
    ).toBe(true);
  });

  it("detects pending actions and active runs on the active session", () => {
    expect(
      hasActiveRunInWorkspace({
        sessions: [],
        activeSession: { status: "idle", pendingActions: [{ id: "a1" }] },
      }),
    ).toBe(true);
    expect(
      hasActiveRunInWorkspace({
        sessions: [],
        activeSession: { status: "idle", runs: [{ status: "running" }] },
      }),
    ).toBe(true);
    expect(
      hasActiveRunInWorkspace({
        sessions: [],
        activeSession: { status: "idle", runs: [{ status: "awaiting_approval" }] },
      }),
    ).toBe(true);
  });

  it("returns false when no session, run, or action is active", () => {
    expect(
      hasActiveRunInWorkspace({
        sessions: [{ status: "idle" }, { status: "completed" }],
        activeSession: {
          status: "idle",
          pendingActions: [],
          runs: [{ status: "completed" }, { status: "failed" }],
        },
      }),
    ).toBe(false);
    expect(
      hasActiveRunInWorkspace({ sessions: [], activeSession: null }),
    ).toBe(false);
  });
});
