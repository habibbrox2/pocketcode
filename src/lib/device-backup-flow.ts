export type BackupFlowIntent = "setup" | "restore";

export type BackupFlowStep =
  | "passphrase-new"
  | "passphrase-restore"
  | "choose-existing"
  | "error-no-backup";

export function nextBackupStep(intent: BackupFlowIntent, hasExistingBackup: boolean): BackupFlowStep {
  if (intent === "setup") {
    return hasExistingBackup ? "choose-existing" : "passphrase-new";
  }
  return hasExistingBackup ? "passphrase-restore" : "error-no-backup";
}

type SessionActivity = {
  status?: string;
  pendingActions?: unknown[];
  runs?: Array<{ status?: string }>;
};

const ACTIVE_RUN_STATUSES = new Set(["running", "awaiting_approval"]);

/**
 * Mirrors the native restore/clear guard: a workspace is active when the active
 * session, its runs/actions, or any other session summary is running or waiting
 * for approval. Session summaries carry no runs/pending actions, so awaiting
 * sessions must be detected from their status.
 */
export function hasActiveRunInWorkspace(data: {
  sessions: ReadonlyArray<SessionActivity>;
  activeSession: SessionActivity | null;
}): boolean {
  const activeSession = data.activeSession;
  return (
    ACTIVE_RUN_STATUSES.has(activeSession?.status ?? "") ||
    (activeSession?.pendingActions?.length ?? 0) > 0 ||
    Boolean(activeSession?.runs?.some((run) => ACTIVE_RUN_STATUSES.has(run.status ?? ""))) ||
    data.sessions.some((item) => ACTIVE_RUN_STATUSES.has(item.status ?? ""))
  );
}
