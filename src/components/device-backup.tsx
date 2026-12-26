"use client";

import {
  useEffect,
  useRef,
  useState,
  type CSSProperties,
  type ReactElement,
  type ReactNode,
} from "react";
import {
  ArrowDownToLine,
  CircleAlert,
  Database,
  LoaderCircle,
  RefreshCw,
  ShieldCheck,
  Trash2,
} from "lucide-react";
import {
  backupNow,
  chooseBackupFolder,
  clearAllDeviceData,
  deleteDeviceBackup,
  deviceBackupAvailable,
  getDeviceBackupStatus,
  restoreFromDeviceBackup,
  setupDeviceBackup,
  validateBackupPassphrase,
  type BackupFolderInfo,
  type BackupStatus,
} from "@/lib/device-backup";
import { nextBackupStep, type BackupFlowIntent } from "@/lib/device-backup-flow";
import { readDeviceValue, writeDeviceValue } from "@/lib/device-storage";
import { NativeCard, NativeRow, NativeSheet } from "./screen-ui";

const BACKUP_PROMPT_KEY = "pocketcode:backup-prompted-v1";
const ACTIVE_RUN_MESSAGE = "Finish or stop the active run first.";

type Notify = (message: string, error?: boolean) => void;

const SHEET_HOST_STYLE = {
  position: "fixed",
  top: 0,
  right: 0,
  bottom: 0,
  left: 0,
  zIndex: 80,
  pointerEvents: "none",
  "--n-bg": "#f3f2ee",
  "--n-card": "#ffffff",
  "--n-text": "#20201e",
  "--n-muted": "#62635e",
  "--n-faint": "#8a8b84",
  "--n-line": "#e6e5df",
  "--n-blue": "#2488d8",
} as CSSProperties;

function SheetHost({ children }: { children: ReactNode }) {
  return <div style={SHEET_HOST_STYLE}>{children}</div>;
}

function errorMessage(error: unknown): string {
  if (error instanceof Error) return error.message;
  return String(error);
}

function reloadAfterDataChange(): void {
  try {
    window.localStorage.clear();
  } catch {
    // Best-effort: storage may be unavailable.
  }
  window.location.reload();
}

function formatLastBackup(value: string | null): string {
  if (!value) return "Never";
  const parsed = new Date(value);
  return Number.isNaN(parsed.getTime()) ? value : parsed.toLocaleString();
}

type FlowState =
  | { step: "choose-existing"; folder: BackupFolderInfo }
  | { step: "passphrase-new"; folder: BackupFolderInfo; replaceExisting: boolean }
  | { step: "passphrase-restore"; folder: BackupFolderInfo }
  | { step: "error-no-backup"; folder: BackupFolderInfo };

function useBackupFlow({
  notify,
  restoreBlocked = false,
  onSetupSuccess,
}: {
  notify: Notify;
  restoreBlocked?: boolean;
  onSetupSuccess?: (status: BackupStatus) => void;
}) {
  const [flow, setFlow] = useState<FlowState | null>(null);
  const [picking, setPicking] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [passphrase, setPassphrase] = useState("");
  const [confirmation, setConfirmation] = useState("");
  const [error, setError] = useState<string | null>(null);
  const pickLock = useRef(false);

  const resetFields = () => {
    setPassphrase("");
    setConfirmation("");
    setError(null);
  };

  const closeFlow = () => {
    if (submitting) return;
    setFlow(null);
    resetFields();
  };

  const startFlow = async (intent: BackupFlowIntent) => {
    if (pickLock.current) return;
    if (intent === "restore" && restoreBlocked) {
      notify(ACTIVE_RUN_MESSAGE, true);
      return;
    }
    pickLock.current = true;
    setPicking(true);
    setError(null);
    try {
      const folder = await chooseBackupFolder();
      const step = nextBackupStep(intent, folder.hasExistingBackup);
      resetFields();
      if (step === "choose-existing") setFlow({ step, folder });
      else if (step === "passphrase-new") setFlow({ step, folder, replaceExisting: false });
      else if (step === "passphrase-restore") setFlow({ step, folder });
      else setFlow({ step, folder });
    } catch (caught) {
      notify(errorMessage(caught), true);
    } finally {
      pickLock.current = false;
      setPicking(false);
    }
  };

  const startSetup = () => startFlow("setup");
  const startRestore = () => startFlow("restore");

  const chooseRestoreExisting = () => {
    if (!flow || flow.step !== "choose-existing") return;
    if (restoreBlocked) {
      notify(ACTIVE_RUN_MESSAGE, true);
      return;
    }
    resetFields();
    setFlow({ step: "passphrase-restore", folder: flow.folder });
  };

  const chooseReplaceExisting = () => {
    if (!flow || flow.step !== "choose-existing") return;
    resetFields();
    setFlow({ step: "passphrase-new", folder: flow.folder, replaceExisting: true });
  };

  const submitNew = async () => {
    if (!flow || flow.step !== "passphrase-new" || submitting) return;
    const validation = validateBackupPassphrase(passphrase, confirmation);
    if (validation) {
      setError(validation);
      notify(validation, true);
      return;
    }
    const replaceExisting = flow.replaceExisting;
    setSubmitting(true);
    setError(null);
    try {
      const next = await setupDeviceBackup(passphrase, replaceExisting);
      setFlow(null);
      resetFields();
      onSetupSuccess?.(next);
      notify(replaceExisting ? "Backup replaced and enabled" : "Device backup enabled");
    } catch (caught) {
      const message = errorMessage(caught);
      setError(message);
      notify(message, true);
    } finally {
      setSubmitting(false);
    }
  };

  const submitRestore = async () => {
    if (!flow || flow.step !== "passphrase-restore" || submitting) return;
    if (restoreBlocked) {
      setError(ACTIVE_RUN_MESSAGE);
      notify(ACTIVE_RUN_MESSAGE, true);
      return;
    }
    const validation = validateBackupPassphrase(passphrase);
    if (validation) {
      setError(validation);
      notify(validation, true);
      return;
    }
    setSubmitting(true);
    setError(null);
    try {
      await restoreFromDeviceBackup(passphrase);
      resetFields();
      setFlow(null);
      reloadAfterDataChange();
    } catch (caught) {
      const message = errorMessage(caught);
      setError(message);
      notify(message, true);
    } finally {
      setSubmitting(false);
    }
  };

  const sheets = (
    <SheetHost>
      <NativeSheet
        open={flow?.step === "choose-existing"}
        title="Backup already exists"
        onClose={closeFlow}
      >
        {flow?.step === "choose-existing" && (
          <>
            <p className="native-sheet-copy">
              The folder <strong>{flow.folder.folderName}</strong> already contains a PocketCode
              backup. Restore it with its passphrase, or replace it with a new backup. Nothing is
              changed until you confirm.
            </p>
            <button
              type="button"
              className="native-black-button"
              disabled={restoreBlocked}
              onClick={chooseRestoreExisting}
            >
              <ArrowDownToLine size={17} /> Restore existing backup
            </button>
            {restoreBlocked && (
              <p className="native-sheet-copy" role="status">
                {ACTIVE_RUN_MESSAGE}
              </p>
            )}
            <button
              type="button"
              className="native-danger-solid"
              onClick={chooseReplaceExisting}
            >
              <RefreshCw size={17} /> Replace with a new backup
            </button>
            <button type="button" className="native-outline-button" onClick={closeFlow}>
              Cancel
            </button>
          </>
        )}
      </NativeSheet>
      <NativeSheet
        open={flow?.step === "passphrase-new"}
        title={
          flow?.step === "passphrase-new" && flow.replaceExisting
            ? "Replace backup"
            : "Create a backup passphrase"
        }
        onClose={closeFlow}
      >
        {flow?.step === "passphrase-new" && (
          <>
            <p className="native-sheet-copy">
              Your backup in <strong>{flow.folder.folderName}</strong> is encrypted with this
              passphrase. Use at least 8 characters. If you forget it, the backup cannot be
              restored.
              {flow.replaceExisting
                ? " The existing backup is replaced only after the new encrypted snapshot is written and verified."
                : ""}
            </p>
            <input
              className="native-text-input"
              type="password"
              value={passphrase}
              onChange={(event) => setPassphrase(event.target.value)}
              placeholder="At least 8 characters"
              aria-label="New backup passphrase"
              autoComplete="new-password"
              autoCapitalize="none"
              style={{ marginBottom: 10 }}
            />
            <input
              className="native-text-input"
              type="password"
              value={confirmation}
              onChange={(event) => setConfirmation(event.target.value)}
              placeholder="Repeat passphrase"
              aria-label="Confirm backup passphrase"
              autoComplete="new-password"
              autoCapitalize="none"
            />
            {error && (
              <p className="native-sheet-copy" role="alert">
                {error}
              </p>
            )}
            <button
              type="button"
              className="native-black-button"
              disabled={submitting}
              onClick={() => void submitNew()}
            >
              {submitting ? <LoaderCircle className="spin" size={17} /> : <ShieldCheck size={17} />}{" "}
              {flow.replaceExisting ? "Replace with new backup" : "Set up backup"}
            </button>
            <button
              type="button"
              className="native-outline-button"
              disabled={submitting}
              onClick={closeFlow}
            >
              Cancel
            </button>
          </>
        )}
      </NativeSheet>
      <NativeSheet
        open={flow?.step === "passphrase-restore"}
        title="Restore from backup"
        onClose={closeFlow}
      >
        {flow?.step === "passphrase-restore" && (
          <>
            <p className="native-sheet-copy">
              Restoring replaces all current projects, sessions, providers, preferences, and device
              data with the backup in <strong>{flow.folder.folderName}</strong>. Enter the backup
              passphrase to continue.
            </p>
            <input
              className="native-text-input"
              type="password"
              value={passphrase}
              onChange={(event) => setPassphrase(event.target.value)}
              placeholder="Backup passphrase"
              aria-label="Backup passphrase"
              autoComplete="current-password"
              autoCapitalize="none"
            />
            {error && (
              <p className="native-sheet-copy" role="alert">
                {error}
              </p>
            )}
            <button
              type="button"
              className="native-black-button"
              disabled={submitting}
              onClick={() => void submitRestore()}
            >
              {submitting ? (
                <LoaderCircle className="spin" size={17} />
              ) : (
                <ArrowDownToLine size={17} />
              )}{" "}
              Restore backup
            </button>
            <button
              type="button"
              className="native-outline-button"
              disabled={submitting}
              onClick={closeFlow}
            >
              Cancel
            </button>
          </>
        )}
      </NativeSheet>
      <NativeSheet
        open={flow?.step === "error-no-backup"}
        title="No backup found"
        onClose={closeFlow}
      >
        {flow?.step === "error-no-backup" && (
          <>
            <p className="native-sheet-copy">
              No PocketCode backup was found in <strong>{flow.folder.folderName}</strong>. Choose
              the folder that contains <code>pocketcode-backup.pcb</code> and try again.
            </p>
            <button
              type="button"
              className="native-black-button"
              disabled={picking}
              onClick={() => void startFlow("restore")}
            >
              {picking ? (
                <LoaderCircle className="spin" size={17} />
              ) : (
                <ArrowDownToLine size={17} />
              )}{" "}
              Choose another folder
            </button>
            <button type="button" className="native-outline-button" onClick={closeFlow}>
              Close
            </button>
          </>
        )}
      </NativeSheet>
    </SheetHost>
  );

  return {
    picking,
    submitting,
    startSetup,
    startRestore,
    sheets,
  };
}

export function DeviceBackupCard({
  notify,
  hasActiveRun,
}: {
  notify: Notify;
  hasActiveRun: boolean;
}): ReactElement | null {
  const available = deviceBackupAvailable();
  const [status, setStatus] = useState<BackupStatus | null>(null);
  const [loaded, setLoaded] = useState(false);
  const [busyAction, setBusyAction] = useState<
    "backup" | "delete" | "clear" | "deviceOnly" | null
  >(null);
  const [deleteOpen, setDeleteOpen] = useState(false);
  const [clearOpen, setClearOpen] = useState(false);
  const [clearPhrase, setClearPhrase] = useState("");
  const [clearError, setClearError] = useState<string | null>(null);
  const [clearFailed, setClearFailed] = useState(false);
  const notifyRef = useRef(notify);
  const hasConfiguredFolder = Boolean(status?.folderName);

  useEffect(() => {
    notifyRef.current = notify;
  }, [notify]);

  useEffect(() => {
    if (!available) return;
    let cancelled = false;
    void getDeviceBackupStatus()
      .then((next) => {
        if (cancelled) return;
        setStatus(next);
        setLoaded(true);
      })
      .catch((caught) => {
        if (cancelled) return;
        setLoaded(true);
        notifyRef.current(errorMessage(caught), true);
      });
    return () => {
      cancelled = true;
    };
  }, [available]);

  const flow = useBackupFlow({
    notify,
    restoreBlocked: hasActiveRun,
    onSetupSuccess: (next) => setStatus(next),
  });

  const refreshStatus = async () => {
    if (!available) return;
    try {
      const next = await getDeviceBackupStatus();
      if (next) setStatus(next);
    } catch {
      // The explicit action error is already surfaced to the user.
    }
  };

  const runBackupNow = async () => {
    if (busyAction) return;
    setBusyAction("backup");
    try {
      const next = await backupNow();
      setStatus(next);
      notify("Device backup saved");
    } catch (caught) {
      notify(errorMessage(caught), true);
      await refreshStatus();
    } finally {
      setBusyAction(null);
    }
  };

  const openDelete = () => {
    if (busyAction) return;
    setDeleteOpen(true);
  };

  const closeDelete = () => {
    if (busyAction === "delete") return;
    setDeleteOpen(false);
  };

  const runDeleteBackup = async () => {
    if (busyAction) return;
    setBusyAction("delete");
    try {
      const next = await deleteDeviceBackup();
      setStatus(next);
      setDeleteOpen(false);
      notify("Device backup deleted");
    } catch (caught) {
      notify(errorMessage(caught), true);
      await refreshStatus();
    } finally {
      setBusyAction(null);
    }
  };

  const openClear = () => {
    if (hasActiveRun) {
      notify(ACTIVE_RUN_MESSAGE, true);
      return;
    }
    setClearPhrase("");
    setClearError(null);
    setClearFailed(false);
    setClearOpen(true);
  };

  const closeClear = () => {
    if (busyAction === "clear" || busyAction === "deviceOnly") return;
    setClearOpen(false);
    setClearPhrase("");
    setClearError(null);
    setClearFailed(false);
  };

  const runFullClear = async () => {
    if (hasActiveRun) {
      setClearError(ACTIVE_RUN_MESSAGE);
      notify(ACTIVE_RUN_MESSAGE, true);
      return;
    }
    if (clearPhrase !== "CLEAR ALL" || busyAction) return;
    setBusyAction("clear");
    setClearError(null);
    setClearFailed(false);
    try {
      const result = await clearAllDeviceData(false);
      if (!result.cleared) {
        throw new Error("Could not clear app data.");
      }
      if (result.backupRemains) {
        notify(
          hasConfiguredFolder
            ? "Device data was cleared, but the backup file remains in your selected folder."
            : "Device data was cleared, but a backup saved by an earlier install may remain in its folder and could not be deleted here.",
          true,
        );
        window.setTimeout(reloadAfterDataChange, 1200);
        return;
      }
      reloadAfterDataChange();
    } catch (caught) {
      const message = errorMessage(caught);
      setClearError(message);
      setClearFailed(true);
      notify(message, true);
    } finally {
      setBusyAction(null);
    }
  };

  const runDeviceOnlyClear = async () => {
    if (hasActiveRun) {
      setClearError(ACTIVE_RUN_MESSAGE);
      notify(ACTIVE_RUN_MESSAGE, true);
      return;
    }
    if (busyAction || clearPhrase !== "CLEAR ALL") return;
    setBusyAction("deviceOnly");
    setClearError(null);
    try {
      const result = await clearAllDeviceData(true);
      if (!result.cleared) {
        throw new Error("Could not clear app data.");
      }
      const message = result.backupRemains
        ? "Device data cleared. The backup file remains in your selected folder."
        : "Device data cleared.";
      notify(message, result.backupRemains);
      window.setTimeout(reloadAfterDataChange, 1200);
    } catch (caught) {
      const message = errorMessage(caught);
      setClearError(message);
      notify(message, true);
    } finally {
      setBusyAction(null);
    }
  };

  if (!available) return null;

  const enabled = Boolean(status?.enabled);
  const actionsDisabled = Boolean(busyAction) || flow.picking || flow.submitting;
  const hasBackup = Boolean(status && (status.enabled || status.folderName));

  return (
    <>
      <NativeCard>
        <NativeRow
          icon={<Database size={21} />}
          title="Device backup"
          description={
            status
              ? enabled
                ? `Encrypted snapshot in ${status.folderName ?? "your selected folder"}`
                : "Not set up. Choose a folder and passphrase to protect this device's data."
              : loaded
                ? "Backup status is unavailable."
                : "Checking device backup status…"
          }
          value={
            status
              ? enabled
                ? "Enabled"
                : "Disabled"
              : loaded
                ? "Unavailable"
                : "Checking…"
          }
        />
        {status && (
          <NativeRow title="Last backup" description={formatLastBackup(status.lastBackupAt)} />
        )}
        {status && (
          <NativeRow title="Backup folder" description={status.folderName ?? "No folder selected"} />
        )}
        {status?.lastError && (
          <NativeRow danger title="Last backup error" description={status.lastError} />
        )}
      </NativeCard>
      {hasActiveRun && (
        <div className="native-warning" role="status">
          <CircleAlert size={18} />
          <span>{ACTIVE_RUN_MESSAGE}</span>
        </div>
      )}
      <NativeCard>
        <NativeRow
          icon={
            flow.picking ? (
              <LoaderCircle className="spin" size={21} />
            ) : (
              <ShieldCheck size={21} />
            )
          }
          title="Set up device backup"
          description={
            enabled
              ? "Choose a folder and passphrase to reconfigure the encrypted backup."
              : "Choose a folder and passphrase to start encrypted automatic backups."
          }
          onClick={() => void flow.startSetup()}
          disabled={actionsDisabled}
        />
        <NativeRow
          icon={<ArrowDownToLine size={21} />}
          title="Restore from backup"
          description="Replace current device data with an encrypted backup from a chosen folder."
          onClick={() => void flow.startRestore()}
          disabled={hasActiveRun || actionsDisabled}
        />
        <NativeRow
          icon={
            busyAction === "backup" ? (
              <LoaderCircle className="spin" size={21} />
            ) : (
              <RefreshCw size={21} />
            )
          }
          title="Back up now"
          description={
            enabled
              ? "Write an encrypted snapshot immediately."
              : "Set up device backup first."
          }
          onClick={() => void runBackupNow()}
          disabled={!enabled || actionsDisabled}
        />
        <NativeRow
          danger
          icon={
            busyAction === "delete" ? (
              <LoaderCircle className="spin" size={21} />
            ) : (
              <Trash2 size={21} />
            )
          }
          title="Delete backup"
          description="Delete the encrypted backup snapshot and disable automatic backups. Local device data remains."
          onClick={openDelete}
          disabled={!hasBackup || actionsDisabled}
        />
      </NativeCard>
      <NativeCard>
        <NativeRow
          danger
          icon={
            busyAction === "clear" || busyAction === "deviceOnly" ? (
              <LoaderCircle className="spin" size={21} />
            ) : (
              <Trash2 size={21} />
            )
          }
          title="Clear all data"
          description="Delete all projects, sessions, providers, memories, preferences, and the device backup. This cannot be undone."
          onClick={openClear}
          disabled={hasActiveRun || actionsDisabled}
        />
      </NativeCard>
      {flow.sheets}
      <SheetHost>
        <NativeSheet open={deleteOpen} title="Delete device backup?" onClose={closeDelete}>
          <p className="native-sheet-copy">
            This deletes the encrypted backup snapshot from your chosen folder and turns off
            automatic backups. Projects and data on this device are not deleted.
          </p>
          <button
            type="button"
            className="native-danger-solid"
            disabled={busyAction === "delete"}
            onClick={() => void runDeleteBackup()}
          >
            {busyAction === "delete" ? (
              <LoaderCircle className="spin" size={17} />
            ) : (
              <Trash2 size={17} />
            )}{" "}
            Delete backup
          </button>
          <button
            type="button"
            className="native-outline-button"
            disabled={busyAction === "delete"}
            onClick={closeDelete}
          >
            Cancel
          </button>
        </NativeSheet>
      </SheetHost>
      <SheetHost>
        <NativeSheet open={clearOpen} title="Clear all data?" onClose={closeClear}>
          <p className="native-sheet-copy">
            This permanently deletes all local projects, sessions, runs, messages, providers, API
            keys, memories, preferences, connector tokens, and the device backup snapshot.{" "}
            {hasConfiguredFolder
              ? "The backup file in your chosen folder is deleted too."
              : "No backup folder is configured on this device, so a backup saved by an earlier install cannot be deleted here and may remain in that folder."}{" "}
            Type <strong>CLEAR ALL</strong> to confirm.
          </p>
          {hasActiveRun && (
            <p className="native-sheet-copy" role="status">
              {ACTIVE_RUN_MESSAGE}
            </p>
          )}
          <input
            className="native-text-input"
            value={clearPhrase}
            onChange={(event) => setClearPhrase(event.target.value)}
            placeholder="CLEAR ALL"
            aria-label="Type CLEAR ALL to confirm"
            autoCapitalize="characters"
          />
          {clearError && (
            <p className="native-sheet-copy" role="alert">
              {clearError}
            </p>
          )}
          <button
            type="button"
            className="native-danger-solid"
            disabled={clearPhrase !== "CLEAR ALL" || Boolean(busyAction) || hasActiveRun}
            onClick={() => void runFullClear()}
          >
            {busyAction === "clear" ? (
              <LoaderCircle className="spin" size={17} />
            ) : (
              <Trash2 size={17} />
            )}{" "}
            Clear all data permanently
          </button>
          {clearFailed && (
            <>
              <p className="native-sheet-copy">
                Nothing was cleared. You can delete the backup folder manually, or clear only
                local device data. The external backup file will remain in your selected folder
                and can still be restored later.
              </p>
              <button
                type="button"
                className="native-outline-button"
                disabled={clearPhrase !== "CLEAR ALL" || Boolean(busyAction) || hasActiveRun}
                onClick={() => void runDeviceOnlyClear()}
              >
                {busyAction === "deviceOnly" ? (
                  <LoaderCircle className="spin" size={17} />
                ) : (
                  <Trash2 size={17} />
                )}{" "}
                Clear device data only (backup file remains)
              </button>
            </>
          )}
        </NativeSheet>
      </SheetHost>
    </>
  );
}

export function RestoreBackupAction({ notify }: { notify: Notify }): ReactElement | null {
  const available = deviceBackupAvailable();
  const flow = useBackupFlow({ notify });

  if (!available) return null;

  return (
    <>
      <button
        type="button"
        className="button button-ghost"
        disabled={flow.picking || flow.submitting}
        onClick={() => void flow.startRestore()}
      >
        {flow.picking ? (
          <LoaderCircle className="spin" size={15} />
        ) : (
          <ArrowDownToLine size={15} />
        )}{" "}
        Restore from backup
      </button>
      {flow.sheets}
    </>
  );
}

export function BackupSetupPrompt({
  notify,
  shouldOffer,
}: {
  notify: Notify;
  shouldOffer: boolean;
}): ReactElement | null {
  const available = deviceBackupAvailable();
  const [status, setStatus] = useState<BackupStatus | null>(null);
  const [checked, setChecked] = useState(false);
  const [prompted, setPrompted] = useState(false);
  const [loadFailed, setLoadFailed] = useState(false);
  const [declining, setDeclining] = useState(false);

  useEffect(() => {
    if (!available || !shouldOffer) return;
    let cancelled = false;
    void Promise.all([getDeviceBackupStatus(), readDeviceValue(BACKUP_PROMPT_KEY)])
      .then(([nextStatus, stored]) => {
        if (cancelled) return;
        setStatus(nextStatus);
        setPrompted(Boolean(stored));
        setLoadFailed(false);
        setChecked(true);
      })
      .catch(() => {
        if (cancelled) return;
        setLoadFailed(true);
        setChecked(true);
      });
    return () => {
      cancelled = true;
    };
  }, [available, shouldOffer]);

  const flow = useBackupFlow({
    notify,
    onSetupSuccess: (next) => setStatus(next),
  });

  const decline = async () => {
    if (declining) return;
    setDeclining(true);
    await writeDeviceValue(BACKUP_PROMPT_KEY, "1");
    setPrompted(true);
    setDeclining(false);
  };

  if (
    !available ||
    !shouldOffer ||
    !checked ||
    loadFailed ||
    !status ||
    status.enabled ||
    prompted
  ) {
    return null;
  }

  return (
    <>
      <SheetHost>
        <NativeSheet
          open
          title="Keep your data across reinstalls"
          onClose={() => void decline()}
        >
          <p className="native-sheet-copy">
            Back up projects, providers, API keys, connectors, memories, and preferences to an
            encrypted snapshot in a folder you choose, so you can restore them after a reinstall.
          </p>
          <p className="native-sheet-copy">
            You can set up or change device backup later in Privacy → Device backup.
          </p>
          <button
            type="button"
            className="native-black-button"
            disabled={flow.picking}
            onClick={() => void flow.startSetup()}
          >
            {flow.picking ? (
              <LoaderCircle className="spin" size={17} />
            ) : (
              <ShieldCheck size={17} />
            )}{" "}
            Set up backup
          </button>
          <button
            type="button"
            className="native-outline-button"
            disabled={declining || flow.picking}
            onClick={() => void decline()}
          >
            {declining ? <LoaderCircle className="spin" size={17} /> : null} Not now
          </button>
        </NativeSheet>
      </SheetHost>
      {flow.sheets}
    </>
  );
}
