"use client";

import Link from "next/link";
import { useCallback, useEffect, useRef, useState } from "react";
import { App } from "@capacitor/app";
import { STANDALONE_EMPTY_PROJECT, isStandaloneChatSession } from "@/lib/standalone-chat";
import { Capacitor } from "@capacitor/core";
import {
  Activity,
  ArrowLeft,
  Bot,
  Check,
  ChevronDown,
  ChevronRight,
  CircleAlert,
  FolderGit2,
  Files,
  Globe2,
  KeyRound,
  LoaderCircle,
  LockKeyhole,
  Menu,
  MessageSquare,
  Plus,
  RefreshCw,
  Search,
  Settings2,
  SquarePen,
  Trash2,
  X,
} from "lucide-react";
import type { AttachmentDTO, BootstrapDTO, FileDTO, MessageDTO, ProviderDTO } from "@/lib/types";
import { apiFetch, getApiBase, isEmbeddedLocalOrigin, isLoopbackApiBase, parseApiResponse, setApiBase, setApiToken } from "@/lib/api-client";
import { readServerToken, readServerUrl, readWorkspacePreferences, writeWorkspacePreferences } from "@/lib/client-preferences";
import { ChatView } from "./chat-view";
import { ShineBorder } from "./magicui/shine-border";
import { Button } from "./ui/button";
import { FilesView } from "./files-view";
import { nativeImpact } from "./native-runtime";
import { ProviderModal } from "./provider-modal";
import { RunsView } from "./runs-view";
import { ServerSetup } from "./server-setup";
import { SettingsPanel } from "./settings-panel";
import { MobileScreenHost } from "./mobile-screen-host";
import type { MobileScreen } from "./screen-ui";
import type { AppPreferences } from "@/lib/app-preferences";
import { NativeAppLock } from "@/lib/native-app-lock";
import { DEFAULT_CHAT_SELECTION, defaultModelForProvider, loadChatSelection, saveChatSelection, shouldPersistChatSelection, type ChatSelection } from "@/lib/chat-selection";
import { filterSessions, groupSessionsByRecency, isFreshEmptySession } from "@/lib/chat-navigation";
import { BackupSetupPrompt, RestoreBackupAction } from "./device-backup";

type Tab = "chat" | "files" | "runs" | "settings";

async function requestJSON(url: string, init?: RequestInit) {
  return parseApiResponse(await apiFetch(url, init));
}

export function Workspace() {
  const [data, setData] = useState<BootstrapDTO | null>(null);
  const [tab, setTab] = useState<Tab>("chat");
  const [selectedPath, setSelectedPath] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [initialLoading, setInitialLoading] = useState(true);
  const [fatalError, setFatalError] = useState("");
  const [serverSetupRequired, setServerSetupRequired] = useState(false);
  const [serverSetupOpen, setServerSetupOpen] = useState(false);
  const [providerOpen, setProviderOpen] = useState(false);
  const [editingProvider, setEditingProvider] = useState<ProviderDTO | null>(null);
  // Navigation drawer (chat history + primary nav), modeled on the
  // ChatGPT/Gemini/Grok Android apps. Chat is the default home view:
  // `tab` starts at "chat" and Android back returns there first.
  const [navOpen, setNavOpen] = useState(false);
  const [navQuery, setNavQuery] = useState("");
  const [providerMenuOpen, setProviderMenuOpen] = useState(false);
  const [chatSelection, setChatSelection] = useState<ChatSelection>(() => ({ ...DEFAULT_CHAT_SELECTION }));
  const [chatSelectionLoaded, setChatSelectionLoaded] = useState(false);
  const [screenStack, setScreenStack] = useState<MobileScreen[]>([]);
  const [locked, setLocked] = useState(false);
  const [lockBusy, setLockBusy] = useState(false);
  const [toast, setToast] = useState<{ message: string; error?: boolean } | null>(null);
  const toastTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [firstProjectName, setFirstProjectName] = useState("");
  const [firstProjectDescription, setFirstProjectDescription] = useState("");
  const [creatingFirstProject, setCreatingFirstProject] = useState(false);
  const [standaloneProjectOpen, setStandaloneProjectOpen] = useState(false);
  const optimisticCounter = useRef(0);
  const drawerTouchStartX = useRef<number | null>(null);
  const session = data?.activeSession ?? null;
  const project = data?.projects.find((item) => item.id === session?.projectId) ?? data?.projects[0];
  const provider = data?.providers.find((item) => item.id === session?.providerId);
  const activeScreen = screenStack.at(-1) ?? null;
  // Screen-stack entries are mirrored into History API state so the
  // browser/desktop back button closes screens too; on native Android the
  // Capacitor backButton event (dispatched as "pocket:back") drives the
  // same stack. navDepthRef counts entries this component pushed.
  const navDepthRef = useRef(0);
  const lastBackAtRef = useRef(0);
  const openScreen = (screen: MobileScreen, replace = false) => {
    lastBackAtRef.current = 0;
    if (replace) {
      navDepthRef.current = 1;
      window.history.replaceState({ pocketDepth: 1 }, "");
      setScreenStack([screen]);
    } else {
      const nextLength = screenStack.length + 1;
      navDepthRef.current = nextLength;
      window.history.pushState({ pocketDepth: nextLength }, "");
      setScreenStack([...screenStack, screen]);
    }
  };
  const closeScreen = () => {
    setScreenStack((current) => current.slice(0, -1));
    if (navDepthRef.current > 0) {
      navDepthRef.current -= 1;
      window.history.back();
    }
  };

  const notify = (message: string, error = false) => {
    setToast({ message, error });
    if (toastTimer.current) clearTimeout(toastTimer.current);
    toastTimer.current = setTimeout(() => setToast(null), error ? 7000 : 3500);
  };

  const applyWorkspace = useCallback((workspace: BootstrapDTO) => {
    setData(workspace);
    const activeProject = workspace.projects.find((item) => item.id === workspace.activeSession?.projectId) ?? workspace.projects[0];
    setSelectedPath((current) => activeProject?.files.some((file) => file.path === current) ? current : activeProject?.files[0]?.path ?? null);
  }, []);

  const load = useCallback(async (sessionId?: string, quiet = false): Promise<boolean> => {
    if (!quiet) setInitialLoading(true);
    try {
      const workspace = await requestJSON(`/api/bootstrap${sessionId ? `?sessionId=${sessionId}` : ""}`) as BootstrapDTO;
      applyWorkspace(workspace);
      setFatalError("");
      return true;
    } catch (error) {
      if (!quiet) setFatalError(error instanceof Error ? error.message : "Could not load workspace");
      return false;
    } finally {
      if (!quiet) setInitialLoading(false);
    }
  }, [applyWorkspace]);

  useEffect(() => {
    let cancelled = false;
    Promise.all([readWorkspacePreferences(), readServerUrl(), loadChatSelection(), readServerToken()]).then(([preferences, storedServer, loadedSelection, storedToken]) => {
      if (cancelled) return;
      setChatSelection(loadedSelection);
      setChatSelectionLoaded(true);
      const embeddedLocal = isEmbeddedLocalOrigin();
      if (embeddedLocal) {
        setApiBase("");
        setApiToken("");
      } else {
        if (storedServer) setApiBase(storedServer);
        if (storedToken) setApiToken(storedToken);
      }
      if (preferences.selectedPath) setSelectedPath(preferences.selectedPath);
      const nativePlatform = Capacitor.isNativePlatform();
      if (!embeddedLocal && nativePlatform && getApiBase() && !getApiBase().startsWith("https://") && !isLoopbackApiBase(getApiBase())) setApiBase("");
      if (!embeddedLocal && nativePlatform && !getApiBase()) {
        setServerSetupRequired(true);
        setInitialLoading(false);
        return;
      }
      void (async () => {
        if (await load(preferences.sessionId)) return;
        if (!embeddedLocal) return;
        // The embedded server may still be binding its socket when the
        // WebView runs this first load; retry quietly a few times before
        // surfacing the fatal "Workspace unavailable" screen.
        for (let attempt = 1; attempt <= 4; attempt += 1) {
          await new Promise((resolve) => setTimeout(resolve, 400 * attempt));
          if (cancelled) return;
          if (await load(preferences.sessionId, true)) return;
        }
        if (!cancelled) void load(preferences.sessionId);
      })();
    });
    return () => { cancelled = true; };
  }, [load]);

  // One-time startup reactions (render-phase adjustments per React docs
  // instead of effects): engage the app lock once workspace data is ready,
  // and honor the ?setup=1 deep link by opening the provider modal.
  const [startupApplied, setStartupApplied] = useState(false);
  if (!startupApplied && data && !initialLoading) {
    setStartupApplied(true);
    if (Capacitor.isNativePlatform() && data.preferences.appLock) setLocked(true);
  }
  const [setupParamHandled, setSetupParamHandled] = useState(false);
  if (!setupParamHandled && data && typeof window !== "undefined") {
    setSetupParamHandled(true);
    if (new URLSearchParams(window.location.search).get("setup") === "1") setProviderOpen(true);
  }
  useEffect(() => {
    if (!session?.id || initialLoading) return;
    writeWorkspacePreferences({ sessionId: session.id, selectedPath: selectedPath ?? undefined });
  }, [session?.id, selectedPath, initialLoading]);

  useEffect(() => {
    if ((!busy && session?.status !== "running") || !session?.id) return;
    const timer = window.setInterval(async () => {
      try {
        const workspace = await requestJSON(`/api/bootstrap?sessionId=${session.id}`) as BootstrapDTO;
        applyWorkspace(workspace);
      } catch {
        // The primary request still reports persistent failures.
      }
    }, 3500);
    return () => window.clearInterval(timer);
  }, [busy, session?.id, session?.status, applyWorkspace]);

  const changeTab = (next: Tab) => { lastBackAtRef.current = 0; if (data?.preferences.haptics) nativeImpact(); setTab(next); };

  const send = async (prompt: string, attachments: AttachmentDTO[], mode: "fast" | "reasoning" | "direct" = "direct"): Promise<boolean> => {
    if (!session || !provider) { setProviderOpen(true); return false; }
    setBusy(true);
    if (data?.preferences.haptics) nativeImpact("medium");
    const optimistic: MessageDTO = {
      id: `local-${(optimisticCounter.current += 1)}`, sessionId: session.id, runId: null, role: "user", content: prompt,
      toolName: null, providerCallId: null, toolInput: null, toolOutput: null, attachments, status: "sending", sequence: 999999, createdAt: new Date().toISOString(),
    };
    setData((current) => current?.activeSession ? { ...current, activeSession: { ...current.activeSession, status: "running", messages: [...(current.activeSession.messages ?? []), optimistic] } } : current);
    try {
      const result = await requestJSON("/api/agent", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ sessionId: session.id, prompt, attachments, mode }) }) as { workspace: BootstrapDTO };
      applyWorkspace(result.workspace);
      const latest = result.workspace.activeSession?.runs?.[0];
      if (latest?.status === "failed") notify(latest.error ?? "The run failed", true);
      else if (latest?.status === "awaiting_approval") notify("Review the proposed diff to continue");
      else notify("Run completed");
      // The turn was accepted and stored; a failed run is recovered with Retry,
      // so the composer must not hand the prompt back as an unsent draft.
      return true;
    } catch (error) {
      notify(error instanceof Error ? error.message : "The run failed", true);
      await load(session.id, true);
      return false;
    } finally { setBusy(false); }
  };

  /** Rewind the conversation to just before a message (deletes it and everything after). */
  const revertToMessage = async (message: MessageDTO): Promise<boolean> => {
    if (!session) return false;
    try {
      const result = await requestJSON(`/api/sessions/${session.id}/revert`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ messageId: message.id }),
      }) as { workspace: BootstrapDTO };
      applyWorkspace(result.workspace);
      return true;
    } catch (error) {
      notify(error instanceof Error ? error.message : "Could not revert messages", true);
      await load(session.id, true);
      return false;
    }
  };

  const retry = async (runId: string) => {
    if (!session) return;
    setBusy(true);
    if (data?.preferences.haptics) nativeImpact("medium");
    try {
      const result = await requestJSON("/api/agent/retry", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ runId, sessionId: session.id }),
      }) as { workspace: BootstrapDTO };
      applyWorkspace(result.workspace);
      const latest = result.workspace.activeSession?.runs?.[0];
      if (latest?.status === "failed") notify(latest.error ?? "The retried run failed", true);
      else if (latest?.status === "awaiting_approval") notify("Review the proposed diff to continue");
      else notify("Retry completed");
    } catch (error) {
      notify(error instanceof Error ? error.message : "Could not retry the run", true);
      await load(session.id, true);
    } finally { setBusy(false); }
  };

  const resolve = async (runId: string, decisions: Record<string, "approved" | "rejected">) => {
    if (!session) return;
    setBusy(true); if (data?.preferences.haptics) nativeImpact("medium");
    try {
      const result = await requestJSON("/api/agent/continue", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ runId, sessionId: session.id, decisions }) }) as { workspace: BootstrapDTO };
      applyWorkspace(result.workspace);
      const latest = result.workspace.activeSession?.runs?.[0];
      if (latest?.status === "awaiting_approval") notify("Another mutation needs review");
      else if (latest?.status === "failed") notify(latest.error ?? "The resumed run failed", true);
      else notify("Decisions applied; run completed");
    } catch (error) { notify(error instanceof Error ? error.message : "Could not resume run", true); await load(session.id, true); }
    finally { setBusy(false); }
  };

  const openAddProvider = () => { setEditingProvider(null); setProviderOpen(true); };
  const openCurrentProvider = () => { setEditingProvider(provider ?? null); setProviderOpen(true); };
  const closeProvider = useCallback(() => {
    setProviderOpen(false);
    setEditingProvider(null);
    if (session?.id) load(session.id, true);
  }, [session, load]);

  /** Close the topmost UI layer; returns false when nothing is open. Shared by hardware back and Escape. */
  const closeTopmostLayer = (): boolean => {
    if (providerOpen) { closeProvider(); return true; }
    if (standaloneProjectOpen) { setStandaloneProjectOpen(false); return true; }
    if (providerMenuOpen) { setProviderMenuOpen(false); return true; }
    if (serverSetupOpen) { setServerSetupOpen(false); return true; }
    if (navOpen) { setNavOpen(false); return true; }
    if (activeScreen) { closeScreen(); return true; }
    return false;
  };

  const openScreenFromUrl = (rawUrl: string) => {
    let segment = "";
    try {
      const parsed = new URL(rawUrl);
      segment = parsed.pathname.split("/").filter(Boolean).at(-1) ?? parsed.host;
    } catch {
      segment = rawUrl.split("/").filter(Boolean).at(-1) ?? "";
    }
    const known: MobileScreen[] = ["dashboard", "more", "projects", "connectors", "connectorBrowse", "capabilities", "voice", "app", "personalize", "memory", "privacy", "sharing", "licenses", "about"];
    const screen = known.find((item) => item.toLowerCase() === segment.toLowerCase());
    if (screen) openScreen(screen, true);
    else if (segment === "chat" || segment === "workspace") { setScreenStack([]); setTab("chat"); }
  };

  // Unified back system: native hardware/gesture back arrives as
  // "pocket:back" (NativeRuntime), Escape dispatches the same event, and
  // browser back arrives via popstate (history-synced screen stack).
  // Order: chat overlays (capture, ChatView) -> modal/sheet/menu/drawer/
  // screen layers -> non-chat tab to Chat -> double-back-to-exit (native).
  useEffect(() => {
    const onBack = () => {
      const handledAt = (window as unknown as { __pocketBackHandledAt?: number }).__pocketBackHandledAt ?? 0;
      if (Date.now() - handledAt < 500) return;
      if (locked) { void App.exitApp(); return; }
      if (closeTopmostLayer()) { lastBackAtRef.current = 0; return; }
      if (tab !== "chat") { setTab("chat"); lastBackAtRef.current = 0; return; }
      if (!Capacitor.isNativePlatform()) return;
      const now = Date.now();
      if (now - lastBackAtRef.current < 2000) {
        void App.exitApp();
      } else {
        lastBackAtRef.current = now;
        notify("Press back again to exit");
      }
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.defaultPrevented) return;
      const target = event.target as HTMLElement | null;
      if (target && (target.tagName === "INPUT" || target.tagName === "TEXTAREA" || target.tagName === "SELECT" || target.isContentEditable)) return;
      window.dispatchEvent(new CustomEvent("pocket:back"));
    };
    const onPopState = (event: PopStateEvent) => {
      const state = event.state as { pocketDepth?: unknown } | null;
      const depth = typeof state?.pocketDepth === "number" ? state.pocketDepth : 0;
      navDepthRef.current = depth;
      setScreenStack((current) => (depth < current.length ? current.slice(0, depth) : current));
    };
    const onOpenUrl = (event: Event) => {
      const url = (event as CustomEvent<{ url?: string }>).detail?.url;
      if (url) openScreenFromUrl(url);
    };
    window.addEventListener("pocket:back", onBack);
    window.addEventListener("keydown", onKeyDown);
    window.addEventListener("popstate", onPopState);
    window.addEventListener("pocket:open-url", onOpenUrl);
    return () => {
      window.removeEventListener("pocket:back", onBack);
      window.removeEventListener("keydown", onKeyDown);
      window.removeEventListener("popstate", onPopState);
      window.removeEventListener("pocket:open-url", onOpenUrl);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- closeTopmostLayer/openScreenFromUrl close over the same navigation state listed here
  }, [closeProvider, providerOpen, standaloneProjectOpen, providerMenuOpen, serverSetupOpen, navOpen, activeScreen, tab, locked, screenStack]);
  useEffect(() => {
    if (!Capacitor.isNativePlatform()) return;
    let remove = () => undefined;
    App.addListener("appStateChange", ({ isActive }) => {
      if (!isActive && data?.preferences.appLock) setLocked(true);
    }).then((handle) => { remove = () => { void handle.remove(); }; });
    return () => remove();
  }, [data?.preferences.appLock]);

  const unlock = async () => {
    if (!Capacitor.isNativePlatform()) { setLocked(false); return true; }
    setLockBusy(true);
    try { await NativeAppLock.authenticate(); setLocked(false); return true; }
    catch (error) { notify(error instanceof Error ? error.message : "Device unlock was not completed", true); return false; }
    finally { setLockBusy(false); }
  };

  const updatePreferences = async (values: Partial<AppPreferences>) => {
    if (!data) return false;
    const previous = data.preferences;
    if (values.appLock === true && !previous.appLock) {
      if (!Capacitor.isNativePlatform()) { notify("App lock requires the native Android shell.", true); return false; }
      try {
        const capability = await NativeAppLock.canAuthenticate();
        if (!capability.available) { notify("Set up a device screen lock or biometric before enabling App lock.", true); return false; }
        if (!(await unlock())) return false;
      } catch { notify("Android authentication is unavailable on this device.", true); return false; }
    }
    setData((current) => current ? { ...current, preferences: { ...current.preferences, ...values } } : current);
    try {
      const result = await requestJSON("/api/preferences", { method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify(values) }) as { preferences: AppPreferences };
      setData((current) => current ? { ...current, preferences: result.preferences } : current);
      return true;
    } catch (error) {
      setData((current) => current ? { ...current, preferences: previous } : current);
      notify(error instanceof Error ? error.message : "Could not save setting", true);
      return false;
    }
  };

  const selectProvider = async (id: string) => {
    if (!session || busy || session.providerId === id) return;
    if (session.status !== "idle") { notify("Finish or stop the current run before switching provider.", true); return; }
    setBusy(true);
    try {
      await requestJSON(`/api/sessions/${session.id}`, { method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify({ providerId: id }) });
      await requestJSON(`/api/providers/${id}`, { method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify({ isActive: true }) });
      await load(session.id, true);
      notify("Provider selected for this session");
    } catch (error) {
      notify(error instanceof Error ? error.message : "Could not select provider", true);
      await load(session.id, true); // resync UI after a partial switch
    }
    finally { setBusy(false); }
  };

  const selectModel = async (nextModel: string) => {
    if (!session || !provider) return false;
    if (session.status !== "idle") { notify("Finish or stop the current run before switching model.", true); return false; }
    if (provider.model === nextModel) return true;
    setBusy(true);
    try {
      await requestJSON(`/api/providers/${provider.id}`, { method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify({ model: nextModel }) });
      await requestJSON(`/api/sessions/${session.id}`, { method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify({ providerId: provider.id }) });
      await load(session.id, true);
      notify(`Model switched to ${nextModel}`);
      return true;
    } catch (error) { notify(error instanceof Error ? error.message : "Could not switch model", true); await load(session.id, true); return false; }
    finally { setBusy(false); }
  };

  // Single source of truth for chat header/composer pickers: {provider, model, mode, context, sessionId}.
  // Provider/model/session mirror server state; mode/context persist locally and across app restarts.
  useEffect(() => {
    if (!shouldPersistChatSelection(chatSelectionLoaded)) return;
    void saveChatSelection(chatSelection);
  }, [chatSelection, chatSelectionLoaded]);

  // Mirror server-owned selection fields (provider/model/context/session)
  // whenever they change — render-phase adjustment per React docs. Local
  // mode persists untouched; see updateChatSelection below.
  const chatMirrorKey = `${provider?.id ?? ""}|${provider?.model ?? ""}|${project?.id ?? ""}|${session?.id ?? ""}`;
  const [appliedChatMirrorKey, setAppliedChatMirrorKey] = useState(chatMirrorKey);
  if (chatMirrorKey !== appliedChatMirrorKey) {
    setAppliedChatMirrorKey(chatMirrorKey);
    setChatSelection((current) => {
      const next: ChatSelection = {
        ...current,
        providerId: provider?.id ?? current.providerId,
        model: provider ? defaultModelForProvider(provider) : current.model,
        contextId: project?.id ?? current.contextId,
        sessionId: session?.id ?? current.sessionId,
      };
      return JSON.stringify(next) === JSON.stringify(current) ? current : next;
    });
  }

  const updateChatSelection = (partial: Partial<ChatSelection>) => {
    setChatSelection((current) => ({ ...current, ...partial }));
  };

  // Outside-click / Escape dismissal for the header provider menu.
  useEffect(() => {
    if (!providerMenuOpen) return;
    const onPointerDown = (event: PointerEvent) => {
      if (!(event.target instanceof Element) || !event.target.closest(".provider-picker-wrap")) setProviderMenuOpen(false);
    };
    const onKeyDown = (event: KeyboardEvent) => { if (event.key === "Escape") setProviderMenuOpen(false); };
    document.addEventListener("pointerdown", onPointerDown);
    document.addEventListener("keydown", onKeyDown);
    return () => { document.removeEventListener("pointerdown", onPointerDown); document.removeEventListener("keydown", onKeyDown); };
  }, [providerMenuOpen]);

  // Escape closes the navigation drawer (desktop keyboards / web).
  useEffect(() => {
    if (!navOpen) return;
    const onKeyDown = (event: KeyboardEvent) => { if (event.key === "Escape") setNavOpen(false); };
    document.addEventListener("keydown", onKeyDown);
    return () => document.removeEventListener("keydown", onKeyDown);
  }, [navOpen]);

  const selectProjectContext = async (projectId: string) => {
    if (!data || projectId === project?.id) return;
    const existing = data.sessions.find((item) => item.projectId === projectId);
    setBusy(true);
    try {
      if (existing) {
        const ok = await load(existing.id, true);
        if (!ok) { notify("Could not switch context", true); return; }
      } else {
        const result = await requestJSON("/api/sessions", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ projectId, providerId: provider?.id }) }) as { workspace: BootstrapDTO };
        applyWorkspace(result.workspace);
      }
      updateChatSelection({ contextId: projectId });
    } catch (error) { notify(error instanceof Error ? error.message : "Could not switch context", true); }
    finally { setBusy(false); }
  };

  const providerSaved = async (saved: ProviderDTO, workspace: BootstrapDTO) => {
    // Always apply the change to the session the user is actually viewing.
    // The PATCH response bootstrap may contain a different (most-recent) session.
    const current = session ?? workspace.activeSession;
    const targetSessionId = current?.id;
    const switching = !!targetSessionId && current.providerId !== saved.id;
    const applied = switching && current.status === "idle";
    if (applied) {
      await requestJSON(`/api/sessions/${targetSessionId}`, { method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify({ providerId: saved.id }) });
    }
    if (targetSessionId) await load(targetSessionId, true);
    else applyWorkspace(workspace);
    setProviderOpen(false); setEditingProvider(null);
    if (switching && !applied) notify("Provider saved. It will apply after the current run finishes — switch again from Chat ▸ Change then.", true);
    else notify(`${saved.name} · ${saved.model} saved${applied ? " and selected for this chat" : ""}.`);
  };

  const newSession = async () => {
    if (!project && !isStandaloneChatSession(session, data?.projects ?? [])) return;
    // Already on a fresh empty chat: just go there (and close the
    // drawer) instead of stacking up another empty conversation.
    if (isFreshEmptySession(session)) { setNavOpen(false); setScreenStack([]); setTab("chat"); return; }
    setBusy(true);
    try {
      const result = await requestJSON("/api/sessions", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ ...(project ? { projectId: project.id } : {}), providerId: data?.providers.find((item) => item.isActive)?.id ?? provider?.id }) }) as { workspace: BootstrapDTO };
      applyWorkspace(result.workspace); setNavOpen(false); setTab("chat"); notify("New session ready");
    } catch (error) { notify(error instanceof Error ? error.message : "Could not create session", true); }
    finally { setBusy(false); }
  };

  const removeSession = async (id: string) => {
    if (!window.confirm("Delete this session and its run history? Project files are not affected.")) return;
    setBusy(true);
    try {
      const result = await requestJSON(`/api/sessions/${id}`, { method: "DELETE" }) as { workspace: BootstrapDTO };
      applyWorkspace(result.workspace); setNavOpen(false); notify("Session deleted");
    } catch (error) { notify(error instanceof Error ? error.message : "Could not delete session", true); }
    finally { setBusy(false); }
  };

  const updateSession = async (values: { maxSteps: number; systemPrompt: string }) => {
    if (!session) return;
    setBusy(true);
    try {
      const result = await requestJSON(`/api/sessions/${session.id}`, { method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify(values) }) as { workspace: BootstrapDTO };
      applyWorkspace(result.workspace); notify("Session controls saved");
    } catch (error) { notify(error instanceof Error ? error.message : "Could not save session controls", true); }
    finally { setBusy(false); }
  };

  const fileSaved = (file: FileDTO) => {
    setData((current) => current ? { ...current, projects: current.projects.map((item) => ({ ...item, files: item.files.map((candidate) => candidate.id === file.id ? file : candidate) })) } : current);
  };

  const serverConnected = () => {
    setServerSetupOpen(false);
    setServerSetupRequired(false);
    setData(null);
    setFatalError("");
    setInitialLoading(true);
    void load();
  };

  if (serverSetupRequired) return <ServerSetup title="Connect to your Pocket Code server" canCancel={false} onCancel={() => undefined} onConnected={serverConnected} />;
  if (serverSetupOpen) return <ServerSetup title="Change Pocket Code server" currentUrl={getApiBase()} canCancel={Boolean(data)} onCancel={() => setServerSetupOpen(false)} onConnected={serverConnected} />;
  if (initialLoading && !data) return <div className="workspace-loading"><div className="loading-brand"><span className="brand-mark">P<span /></span><strong>POCKET HARNESS</strong></div><div className="loading-line"><span /></div><p>Opening persistent workspace…</p></div>;
  if (fatalError && !data) return <div className="workspace-fatal"><CircleAlert size={30} /><h1>Workspace unavailable</h1><p>{fatalError}</p>{getApiBase() && <small>Server: {getApiBase()}</small>}<Button onClick={() => load()}><RefreshCw size={16} /> Retry connection</Button><Button variant="outline" onClick={() => setServerSetupOpen(true)}><Settings2 size={16} /> Change server URL</Button><Link href="/">Return to overview</Link></div>;
  // Standalone chatbot mode: the active session is stored without a
  // project (projectId = null) and no projects exist, so render the
  // chatbot directly instead of the workspace (no tabs, no project
  // picker). These sessions need no project at all; creating a real
  // project from the header sheet switches to the full workspace.
  // See lib/standalone-chat.ts.
  if (data && session && isStandaloneChatSession(session, data.projects)) {
    return (
      <div className="standalone-chat">
        <header className="standalone-chat-head">
          <span className="standalone-brand"><span className="brand-mark">P<span /></span><strong>PocketCode</strong><small>Assistant</small></span>
          <span className="standalone-head-actions">
            <button type="button" className="standalone-new-project" onClick={() => { void newSession(); }} disabled={busy}><Plus size={15} /><span className="standalone-head-label">New chat</span></button>
            <button type="button" className="standalone-new-project" onClick={() => setStandaloneProjectOpen(true)}><Plus size={15} /><span className="standalone-head-label">New project</span></button><button type="button" className="standalone-new-project" onClick={() => openScreen("more", true)} aria-label="All screens and settings"><Menu size={15} /><span className="standalone-head-label">Screens</span></button>
          </span>
        </header>
        <ChatView session={session} provider={provider} project={STANDALONE_EMPTY_PROJECT} preferences={data.preferences} notify={notify} onOpenScreen={(screen) => openScreen(screen)} onOpenTab={changeTab} hideContextPicker onPreference={updatePreferences} onRefresh={() => load(session?.id, true)} onRevert={revertToMessage} busy={busy || session.status === "running"} onSend={send} onRetry={retry} onResolve={resolve} onOpenProvider={openCurrentProvider} onSelectModel={selectModel} selection={chatSelection} onSelectionChange={updateChatSelection} projects={data.projects} onSelectContext={selectProjectContext} />
        {standaloneProjectOpen && (
          <div className="standalone-sheet-backdrop" onClick={() => setStandaloneProjectOpen(false)}>
            <div className="standalone-sheet" role="dialog" aria-label="Create a project" onClick={(event) => event.stopPropagation()}>
              <h2>Create a project</h2>
              <p>Projects add files, coding tools, and build runtimes. Until then, this chat works entirely on its own — no project needed.</p>
              <label className="workspace-empty-field"><span>Project name</span><input value={firstProjectName} onChange={(event) => setFirstProjectName(event.target.value)} placeholder="My coding project" maxLength={80} /></label>
              <label className="workspace-empty-field"><span>Description</span><textarea value={firstProjectDescription} onChange={(event) => setFirstProjectDescription(event.target.value)} placeholder="What should the agent understand about this workspace?" rows={3} maxLength={600} /></label>
              <div className="standalone-sheet-actions">
                <Button variant="outline" onClick={() => setStandaloneProjectOpen(false)}>Cancel</Button>
                <Button disabled={!firstProjectName.trim() || creatingFirstProject} onClick={async () => {
                  setCreatingFirstProject(true);
                  try {
                    const result = await requestJSON("/api/projects", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ name: firstProjectName.trim(), description: firstProjectDescription, providerId: data.providers.find((item) => item.isActive)?.id }) }) as { workspace: BootstrapDTO };
                    applyWorkspace(result.workspace);
                    setFirstProjectName("");
                    setFirstProjectDescription("");
                    setStandaloneProjectOpen(false);
                    notify("Project created");
                  } catch (error) { notify(error instanceof Error ? error.message : "Could not create project", true); }
                  finally { setCreatingFirstProject(false); }
                }}>{creatingFirstProject ? <LoaderCircle className="spin" size={16} /> : <Plus size={16} />} Create project</Button>
              </div>
            </div>
          </div>
        )}
        {activeScreen && <MobileScreenHost screen={activeScreen} data={data} onBack={closeScreen} onNavigate={openScreen} onPreference={updatePreferences} onWorkspace={(workspace) => { applyWorkspace(workspace); if (activeScreen === "projects" && workspace.activeSession?.projectId !== session.projectId) { setScreenStack([]); setTab("chat"); } }} onOpenProvider={openAddProvider} onChangeServer={() => setServerSetupOpen(true)} notify={notify} />}
        <ProviderModal open={providerOpen} provider={editingProvider} onClose={closeProvider} onSaved={providerSaved} onDeleted={(workspace) => { applyWorkspace(workspace); setProviderOpen(false); setEditingProvider(null); notify("Provider deleted"); }} />
        {toast && <div className={`app-toast show ${toast.error ? "error" : ""}`} role="status"><span>{toast.message}</span></div>}
      </div>
    );
  }

  if (data && !project) return (
    <div className="workspace-empty">
      <div className="workspace-empty-card">
        <span className="brand-mark">P<span /></span>
        <h1>Create your first project</h1>
        <p>PocketCode has no default project. Create one to get a workspace with starter files and a first chat session.</p>
        <label className="workspace-empty-field"><span>Project name</span><input value={firstProjectName} onChange={(event) => setFirstProjectName(event.target.value)} placeholder="My coding project" maxLength={80} /></label>
        <label className="workspace-empty-field"><span>Description</span><textarea value={firstProjectDescription} onChange={(event) => setFirstProjectDescription(event.target.value)} placeholder="What should the agent understand about this workspace?" rows={3} maxLength={600} /></label>
        <Button className="full-button" disabled={!firstProjectName.trim() || creatingFirstProject} onClick={async () => {
          setCreatingFirstProject(true);
          try {
            const result = await requestJSON("/api/projects", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ name: firstProjectName.trim(), description: firstProjectDescription, providerId: data.providers.find((item) => item.isActive)?.id }) }) as { workspace: BootstrapDTO };
            applyWorkspace(result.workspace); setFirstProjectName(""); setFirstProjectDescription(""); notify("Project created");
          } catch (error) { notify(error instanceof Error ? error.message : "Could not create project", true); }
          finally { setCreatingFirstProject(false); }
        }}>{creatingFirstProject ? <LoaderCircle className="spin" size={16} /> : <Plus size={16} />} Create project</Button>
        <Button variant="outline" className="full-button" onClick={() => { setEditingProvider(data.providers.find((item) => item.isActive) ?? null); setProviderOpen(true); }}><KeyRound size={15} /> {data.providers.length ? "Edit AI provider" : "Connect AI provider"}</Button>
        <RestoreBackupAction notify={notify} />
        <ShineBorder duration={12} shineColor={["#ff8a61", "#ffd29d"]} />
      </div>
      <ProviderModal open={providerOpen} provider={editingProvider} onClose={closeProvider} onSaved={providerSaved} onDeleted={(workspace) => { applyWorkspace(workspace); setProviderOpen(false); setEditingProvider(null); notify("Provider deleted"); }} />
      {toast && <div className={`app-toast show ${toast.error ? "error" : ""}`} role="status"><span>{toast.message}</span></div>}
    </div>
  );
  if (!data || !session || !project) return null;

  const sessionList = <div className="session-list">{data.sessions.map((item) => <div key={item.id} className={`session-item ${item.id === session.id ? "active" : ""}`}><button onClick={() => { load(item.id); setNavOpen(false); setTab("chat"); }}><span className="session-icon"><MessageSquare size={14} /></span><span><strong>{item.title}</strong><small>{item.model || "No provider"} · {new Date(item.updatedAt).toLocaleDateString([], { month: "short", day: "numeric" })}</small></span>{item.status !== "idle" ? <LoaderCircle className="spin" size={13} /> : item.id === session.id ? <ChevronRight size={14} /> : null}</button>{item.id === session.id && data.sessions.length > 1 && <button className="session-delete" onClick={() => removeSession(item.id)} aria-label={`Delete session: ${item.title}`}><Trash2 size={12} /></button>}</div>)}</div>;

  const navSessionGroups = groupSessionsByRecency(filterSessions(data.sessions, navQuery));
  const goToTab = (next: Tab) => { setNavOpen(false); setScreenStack([]); navDepthRef.current = 0; window.history.replaceState({ pocketDepth: 0 }, ""); changeTab(next); };
  const goToScreen = (screen: MobileScreen) => { setNavOpen(false); openScreen(screen, true); };

  return (
    <div
      className={`workspace-app ${data.preferences.fullScreen && (tab === "chat" || tab === "files") ? "workspace-fullscreen" : ""}`}
      onTouchStart={(event) => { drawerTouchStartX.current = event.touches[0]?.clientX ?? null; }}
      onTouchEnd={(event) => {
        // Edge swipe (from the left screen edge) opens the navigation
        // drawer, as in ChatGPT/Gemini/Grok on Android. Mobile widths only.
        const startX = drawerTouchStartX.current;
        drawerTouchStartX.current = null;
        if (startX != null && startX < 28 && (event.changedTouches[0]?.clientX ?? 0) - startX > 64 && window.innerWidth <= 900) setNavOpen(true);
      }}
    >
      <header className="app-header">
        <button className="nav-menu-button" onClick={() => setNavOpen(true)} aria-label="Open navigation menu"><Menu size={20} /></button>
        <div className="app-brand"><Link href="/" className="brand" aria-label="Back to overview"><span className="brand-mark">P<span /></span><span>POCKET<br />HARNESS</span></Link><span className="unofficial-badge">UNOFFICIAL</span></div>
        <button className="mobile-session-button" onClick={() => setNavOpen(true)} aria-label={`Navigation and chats, current: ${session.title}`}><MessageSquare size={16} /><span>{session.title}</span><ChevronDown size={14} /></button>
        <div className="app-breadcrumb"><FolderGit2 size={15} /><span>{project.slug}</span><ChevronRight size={13} /><strong>{session.title}</strong><span className={`session-status status-${session.status}`}><i />{session.status.replaceAll("_", " ")}</span></div>
        <div className="app-header-actions"><button className="nav-new-chat-button" onClick={() => void newSession()} disabled={busy} aria-label="New chat"><SquarePen size={19} /></button><div className="provider-picker-wrap"><button className="provider-pill" onClick={() => provider ? setProviderMenuOpen((value) => !value) : openCurrentProvider()} disabled={busy} aria-haspopup="true" aria-expanded={providerMenuOpen} aria-label={provider ? `Provider: ${provider.name}. Tap to change provider` : "Connect provider"}>{provider ? <><Globe2 size={15} /><span className="provider-picker-name"><span className="provider-mini-dot" />{provider.name}</span><small>{provider.model}</small></> : <><KeyRound size={14} /><span>Connect provider</span></>}<ChevronDown size={13} /></button>{providerMenuOpen && provider && <div className="provider-picker-menu" aria-label="Select provider">{data.providers.map((item) => <button key={item.id} type="button" aria-current={item.id === provider.id ? "true" : undefined} aria-label={`Select provider ${item.name}`} className={item.id === provider.id ? "active" : ""} onClick={() => { setProviderMenuOpen(false); void selectProvider(item.id); }}><Globe2 size={15} /><span><strong>{item.name}</strong><small>{item.model}</small></span>{item.id === provider.id ? <Check size={15} /> : null}</button>)}<button type="button" className="provider-picker-add" aria-label={data.providers.length ? "Edit provider" : "Connect provider"} onClick={() => { setProviderMenuOpen(false); openCurrentProvider(); }}><Plus size={15} /><span><strong>{data.providers.length ? "Edit provider" : "Connect provider"}</strong><small>Add or edit API key and endpoint</small></span></button></div>}</div><button className="icon-button all-screens-trigger" onClick={() => openScreen("more", true)} aria-label="Open all app screens"><Menu size={17} /></button><Link href="/" className="icon-button desktop-only" aria-label="Overview"><ArrowLeft size={17} /></Link></div>
      </header>
      <div className="workspace-grid">
        <aside className="workspace-left">
          <nav className="side-nav" aria-label="Workspace views">
            <button className={tab === "chat" && !activeScreen ? "active" : ""} onClick={() => changeTab("chat")}><MessageSquare size={16} /> Chat{session.pendingActions?.length ? <span className="nav-badge">{session.pendingActions.length}</span> : null}</button>
            <button className={tab === "files" ? "active" : ""} onClick={() => changeTab("files")}><Files size={16} /> Code</button>
            <button className={tab === "runs" ? "active" : ""} onClick={() => changeTab("runs")}><Activity size={16} /> Runs{session.runs?.length ? <span className="nav-badge nav-badge-quiet">{session.runs.length}</span> : null}</button>
            <button className={tab === "settings" ? "active" : ""} onClick={() => changeTab("settings")}><Settings2 size={16} /> Settings</button>
          </nav>
          <section className="left-project"><div className="settings-title"><span>PROJECT</span><span className="sync-label">LIVE</span></div><div className="project-identity"><span><FolderGit2 size={19} /></span><div><strong>{project.name}</strong><small>{project.rootPath}</small></div></div><p>{project.description}</p></section>
          <section className="left-sessions"><div className="settings-title"><span>SESSIONS · {data.sessions.length}</span><button className="icon-button small-icon" onClick={newSession} disabled={busy} aria-label="New session"><Plus size={16} /></button></div>{sessionList}<button className="new-session-button" onClick={newSession} disabled={busy}><Plus size={14} /> New session</button></section>
          <section className="left-files"><div className="settings-title"><span>QUICK FILES</span><button className="text-button" onClick={() => changeTab("files")}>VIEW ALL</button></div>{project.files.slice(0, 6).map((file) => <button key={file.id} onClick={() => { setSelectedPath(file.path); changeTab("files"); }}><Files size={13} /><span>{file.path}</span></button>)}</section>
          <div className="left-footer"><span className="status-dot" /><span>PostgreSQL workspace</span><small>SYNCED</small></div>
        </aside>
        <main className="workspace-main">
          <nav className="workspace-tabs" aria-label="Workspace views">{(["chat", "files", "runs"] as Tab[]).map((item) => <button key={item} className={tab === item ? "active" : ""} onClick={() => changeTab(item)}>{item === "chat" ? <MessageSquare size={15} /> : item === "files" ? <Files size={15} /> : <Activity size={15} />}<span>{item === "runs" ? "Run history" : item[0].toUpperCase() + item.slice(1)}</span>{item === "chat" && session.pendingActions?.length ? <i>{session.pendingActions.length}</i> : item === "runs" && session.runs?.length ? <small>{session.runs.length}</small> : null}</button>)}<div className="tab-spacer" /><span className="context-note">{provider ? <><Bot size={13} /> {provider.protocol === "anthropic" ? "Messages API" : "Chat Completions"}</> : "No model connected"}</span></nav>
          <div className="workspace-view">
            {tab === "chat" && <ChatView session={session} provider={provider} project={project} preferences={data.preferences} notify={notify} onOpenScreen={(screen) => openScreen(screen)} onOpenTab={changeTab} onPreference={updatePreferences} onRefresh={() => load(session?.id, true)} onRevert={revertToMessage} busy={busy || session.status === "running"} onSend={send} onRetry={retry} onResolve={resolve} onOpenProvider={openCurrentProvider} onSelectModel={selectModel} selection={chatSelection} onSelectionChange={updateChatSelection} projects={data.projects} onSelectContext={selectProjectContext} />}
            {tab === "files" && <FilesView project={project} selectedPath={selectedPath} onSelect={setSelectedPath} onFileSaved={fileSaved} onWorkspace={applyWorkspace} />}
            {tab === "runs" && <RunsView session={session} />}
            {tab === "settings" && <div className="mobile-settings-view"><SettingsPanel providers={data.providers} session={session} busy={busy} onAdd={openAddProvider} onEdit={(item) => { setEditingProvider(item); setProviderOpen(true); }} onSelect={selectProvider} onUpdateSession={updateSession} onOpenConnectors={() => openScreen("connectors", true)} /></div>}
          </div>
        </main>
        <aside className="workspace-right"><button className="app-screens-link" onClick={() => openScreen("more", true)}><Menu size={14} /> All app screens <ChevronRight size={13} /></button><SettingsPanel providers={data.providers} session={session} busy={busy} onAdd={openAddProvider} onEdit={(item) => { setEditingProvider(item); setProviderOpen(true); }} onSelect={selectProvider} onUpdateSession={updateSession} onOpenConnectors={() => openScreen("connectors", true)} /></aside>
      </div>
      {!locked && !providerOpen && <BackupSetupPrompt notify={notify} shouldOffer={Boolean(data.projects.length || data.providers.length)} />}
      {/* No mobile bottom tab bar: navigation lives in the drawer
          (hamburger / edge-swipe), matching mainstream chat apps. */}
      {/* Navigation drawer: ChatGPT/Gemini/Grok-style slide-over with new
          chat, search, primary destinations, grouped chat history, and a
          provider/footer. Chat is home; Android back closes this first. */}
      <div className={`nav-drawer-layer ${navOpen ? "is-open" : ""}`} aria-hidden={!navOpen}>
        <button className="modal-scrim" onClick={() => setNavOpen(false)} aria-label="Close navigation" />
        <aside className="nav-drawer" role="dialog" aria-modal="true" aria-label="Navigation menu">
          <header className="nav-drawer-head">
            <span className="brand-mark">P<span /></span>
            <div><strong>Pocket Harness</strong><small>{project.name}</small></div>
            <button className="icon-button" onClick={() => setNavOpen(false)} aria-label="Close navigation"><X size={18} /></button>
          </header>
          <button className="nav-new-chat" onClick={() => void newSession()} disabled={busy}><SquarePen size={17} /> New chat</button>
          <label className="nav-search"><Search size={16} /><input value={navQuery} onChange={(event) => setNavQuery(event.target.value)} placeholder="Search chats" aria-label="Search chats" /></label>
          <nav className="nav-section" aria-label="Primary">
            <button className={`nav-item ${tab === "chat" && !activeScreen ? "active" : ""}`} onClick={() => goToTab("chat")}><MessageSquare size={18} /> Chat{session.pendingActions?.length ? <span className="nav-badge">{session.pendingActions.length}</span> : null}</button>
            <button className={`nav-item ${activeScreen === "projects" ? "active" : ""}`} onClick={() => goToScreen("projects")}><FolderGit2 size={18} /> Projects</button>
            <button className={`nav-item ${tab === "files" && !activeScreen ? "active" : ""}`} onClick={() => goToTab("files")}><Files size={18} /> Code</button>
            <button className={`nav-item ${tab === "runs" && !activeScreen ? "active" : ""}`} onClick={() => goToTab("runs")}><Activity size={18} /> Runs</button>
            <button className={`nav-item ${tab === "settings" && !activeScreen ? "active" : ""}`} onClick={() => goToTab("settings")}><Settings2 size={18} /> Settings</button>
          </nav>
          <div className="nav-scroll">
            <h3>Chats</h3>
            {navSessionGroups.length ? navSessionGroups.map((group) => (
              <section key={group.label} className="nav-group">
                <h4>{group.label}</h4>
                {group.items.map((item) => <div key={item.id} className={`session-item ${item.id === session.id ? "active" : ""}`}>
                  <button onClick={() => { void load(item.id); setNavOpen(false); setTab("chat"); }} aria-current={item.id === session.id ? "true" : undefined} aria-label={`Open chat: ${item.title}`}>
                    <span className="session-icon"><MessageSquare size={14} /></span>
                    <span><strong>{item.title}</strong><small>{item.model || "No provider"} · {new Date(item.updatedAt).toLocaleDateString([], { month: "short", day: "numeric" })}</small></span>
                    {item.status !== "idle" ? <LoaderCircle className="spin" size={13} /> : item.id === session.id ? <ChevronRight size={14} /> : null}
                  </button>
                  {data.sessions.length > 1 && <button className="session-delete" onClick={() => void removeSession(item.id)} aria-label={`Delete chat: ${item.title}`}><Trash2 size={12} /></button>}
                </div>)}
              </section>
            )) : <p className="nav-empty">{navQuery.trim() ? `No chats match "${navQuery.trim()}".` : "No chats yet. Start a new chat above."}</p>}
          </div>
          <footer className="nav-drawer-foot">
            <button className="nav-item" onClick={() => { setNavOpen(false); openCurrentProvider(); }} aria-label={provider ? `Provider: ${provider.name}, ${provider.model}. Edit provider` : "Connect a model provider"}>
              {provider ? <Globe2 size={18} /> : <KeyRound size={18} />}
              <span className="nav-item-copy"><strong>{provider?.name ?? "No provider connected"}</strong><small>{provider?.model ?? "Tap to connect a model"}</small></span>
              <ChevronRight size={15} />
            </button>
            <button className={`nav-item ${activeScreen && activeScreen !== "projects" ? "active" : ""}`} onClick={() => goToScreen("more")}><Menu size={18} /> All screens &amp; settings</button>
            <div className="nav-sync"><span className="status-dot" /><span>PostgreSQL workspace</span><small>SYNCED</small></div>
          </footer>
        </aside>
      </div>
      {activeScreen && <MobileScreenHost screen={activeScreen} data={data} onBack={closeScreen} onNavigate={openScreen} onPreference={updatePreferences} onWorkspace={(workspace) => { applyWorkspace(workspace); if (activeScreen === "projects" && workspace.activeSession?.projectId !== session.projectId) { setScreenStack([]); setTab("chat"); } }} onOpenProvider={openAddProvider} onChangeServer={() => setServerSetupOpen(true)} notify={notify} />}
      <ProviderModal open={providerOpen} provider={editingProvider} onClose={closeProvider} onSaved={providerSaved} onDeleted={(workspace) => { applyWorkspace(workspace); setProviderOpen(false); setEditingProvider(null); notify("Provider deleted"); }} />
      {locked && <div className="native-lock-screen"><span className="brand-mark">P<span /></span><LockKeyhole size={32} /><h2>Workspace locked</h2><p>Authenticate with your Android biometric or device credential to continue.</p><button className="button button-primary" onClick={unlock} disabled={lockBusy}>{lockBusy ? <LoaderCircle className="spin" size={17} /> : <LockKeyhole size={17} />} Unlock Pocket Harness</button></div>}
      <div className={`app-toast ${toast ? "show" : ""} ${toast?.error ? "error" : ""}`} role="status">{toast?.error ? <CircleAlert size={17} /> : <Check size={17} />}<span>{toast?.message}</span><button onClick={() => setToast(null)} aria-label="Dismiss notification"><X size={14} /></button></div>
    </div>
  );
}
