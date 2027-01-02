"use client";

import { useEffect, useState } from "react";
import {
  Activity, ArrowRight, Bot, FolderGit2, KeyRound, LoaderCircle,
  MessageSquare, Plus, Server, ShieldCheck, Star, TrendingUp,
} from "lucide-react";
import type { BootstrapDTO } from "@/lib/types";
import { apiFetch, parseApiResponse } from "@/lib/api-client";
import { NativeCard, NativeEmpty, NativeRow, NativeSectionLabel, NativeSheet, ScreenHeader } from "./screen-ui";
import { fetchRisingRepos, formatStarCount, type TrendingRepo } from "@/lib/github-trending";
import { NumberTicker } from "./magicui/number-ticker";
import { ShineBorder } from "./magicui/shine-border";

export function DashboardView({
  data,
  onWorkspace,
  notify,
  onBack,
  onOpenProvider,
}: {
  data: BootstrapDTO;
  onWorkspace: (workspace: BootstrapDTO) => void;
  notify: (message: string, error?: boolean) => void;
  onBack: () => void;
  onOpenProvider: (provider?: any) => void;
}) {
  const [runtime, setRuntime] = useState<{ ok: boolean; checkedAt: string } | null>(null);
  const [trending, setTrending] = useState<TrendingRepo[] | null>(null);

  // Rising repos from the last 7 days via the keyless GitHub Search API.
  // Empty (offline/rate-limited) simply hides the section.
  useEffect(() => {
    let alive = true;
    void fetchRisingRepos({ days: 7 }).then((repos) => {
      if (alive) setTrending(repos);
    });
    return () => { alive = false; };
  }, []);
  const [checking, setChecking] = useState(false);
  const [creating, setCreating] = useState(false);
  const [name, setName] = useState("");
  const [description, setDescription] = useState("");
  const [busy, setBusy] = useState(false);

  const checkRuntime = async () => {
    setChecking(true);
    try {
      const result = await parseApiResponse<{ ok: boolean }>(await apiFetch("/api/health"));
      setRuntime({ ok: !!result.ok, checkedAt: new Date().toLocaleTimeString() });
    } catch {
      setRuntime({ ok: false, checkedAt: new Date().toLocaleTimeString() });
    } finally {
      setChecking(false);
    }
  };

  useEffect(() => {
  const timer = setTimeout(() => { void checkRuntime(); }, 0);
  return () => clearTimeout(timer);
}, []);

  const openProject = async (projectId: string) => {
    setBusy(true);
    try {
      const existing = data.sessions.find((s) => s.projectId === projectId);
      const result = await parseApiResponse<BootstrapDTO>(
        await apiFetch(existing ? `/api/bootstrap?sessionId=${existing.id}` : "/api/sessions", existing ? undefined : {
          method: "POST", headers: { "content-type": "application/json" },
          body: JSON.stringify({ projectId, providerId: data.activeSession?.providerId }),
        })
      );
      onWorkspace(result); notify("Opened project");
    } catch (error) {
      notify(error instanceof Error ? error.message : "Could not open project", true);
    } finally { setBusy(false); }
  };

  const createProject = async () => {
    if (!name.trim()) return; setBusy(true);
    try {
      const result = await parseApiResponse<{ workspace: BootstrapDTO }>(
        await apiFetch("/api/projects", { method: "POST", headers: { "content-type": "application/json" },
          body: JSON.stringify({ name, description, providerId: data.activeSession?.providerId }) })
      );
      onWorkspace(result.workspace); setCreating(false); setName(""); setDescription(""); notify("Project created");
    } catch (error) {
      notify(error instanceof Error ? error.message : "Could not create project", true);
    } finally { setBusy(false); }
  };

  const recentProjects = [...data.projects].slice(0, 5);
  const recentSessions = [...data.sessions].sort((a, b) => (b.updatedAt ?? "").localeCompare(a.updatedAt ?? "")).slice(0, 6);
  const continueSession = data.activeSession;
  const continueProject = data.projects.find((p) => p.id === continueSession?.projectId);

  return (
    <>
      <ScreenHeader title="Dashboard" onBack={onBack} />
      <div className="native-screen-scroll native-dashboard-screen">
        <NativeSectionLabel>Continue working</NativeSectionLabel>
        {continueSession ? (
          <NativeCard className="dashboard-continue">
            <button className="dashboard-continue-button" onClick={() => onWorkspace(data)} disabled={busy}>
              <span className="dashboard-continue-icon"><MessageSquare size={22} /></span>
              <span>
                <strong>{continueProject?.name ?? "Active session"}</strong>
                <small>{continueSession.title ?? "Continue your conversation"}</small>
                <em><NumberTicker value={continueProject?.files.length ?? 0} /> files · <NumberTicker value={data.providers.length} /> providers</em>
              </span>
              <ArrowRight size={19} />
            </button>
            <ShineBorder duration={9} shineColor={["#ff7849", "#ffb020"]} />
          </NativeCard>
        ) : (
          <NativeEmpty icon={<MessageSquare size={28} />} title="No active session" description="Create a project to start chatting." />
        )}

        <NativeSectionLabel>Quick actions</NativeSectionLabel>
        <div className="dashboard-quick-actions">
          <button className="dashboard-quick-action" onClick={() => setCreating(true)} disabled={busy}>
            <Plus size={20} /> New project
          </button>
          <button className="dashboard-quick-action" onClick={() => onOpenProvider()} disabled={busy}>
            <KeyRound size={20} /> Connect AI provider
          </button>
        </div>

        {trending?.length ? (<>
          <NativeSectionLabel><span className="trending-label"><TrendingUp size={13} /> Trending on GitHub · new this week</span></NativeSectionLabel>
          <NativeCard className="dashboard-trending">
            {trending.slice(0, 6).map((repo) => (
              <a key={repo.fullName} className="trending-row" href={repo.url} target="_blank" rel="noreferrer">
                <span className="trending-main"><strong>{repo.fullName}</strong>{repo.description && <small>{repo.description}</small>}</span>
                <span className="trending-meta">{repo.language && <em>{repo.language}</em>}{repo.stars !== null && <span className="trending-stars"><Star size={12} /> {formatStarCount(repo.stars)}</span>}</span>
              </a>
            ))}
            <a className="trending-more" href="https://github.com/trending" target="_blank" rel="noreferrer">See trending today <ArrowRight size={13} /></a>
          </NativeCard>
        </>) : null}

        <NativeSectionLabel>Recent projects</NativeSectionLabel>
        {recentProjects.length ? (
          <div className="project-list">
            {recentProjects.map((project) => (
              <NativeCard key={project.id} className="project-card">
                <button className="project-open" onClick={() => openProject(project.id)} disabled={busy}>
                  <span className="project-folder"><FolderGit2 size={22} /></span>
                  <span><strong>{project.name}</strong><small>{project.description}</small><em>{project.files.length} files</em></span>
                  <ArrowRight size={19} />
                </button>
              </NativeCard>
            ))}
          </div>
        ) : (
          <NativeEmpty icon={<FolderGit2 size={28} />} title="No projects yet" description="Create your first project to get started." />
        )}

        <NativeSectionLabel>Recent sessions</NativeSectionLabel>
        {recentSessions.length ? (
          <div className="dashboard-sessions">
            {recentSessions.map((session) => (
              <NativeRow key={session.id} title={session.title ?? "Session"} value={session.projectId === data.activeSession?.projectId ? "Active" : "Open"} onClick={async () => {
                setBusy(true);
                try {
                  const result = await parseApiResponse<BootstrapDTO>(await apiFetch(`/api/bootstrap?sessionId=${session.id}`));
                  onWorkspace(result); notify("Opened session");
                } catch (error) { notify(error instanceof Error ? error.message : "Could not open session", true); }
                finally { setBusy(false); }
              }} />
            ))}
          </div>
        ) : (
          <NativeEmpty icon={<MessageSquare size={28} />} title="No sessions yet" description="Sessions appear here as you chat." />
        )}

        <NativeSectionLabel>Runtime status</NativeSectionLabel>
        <NativeCard className="dashboard-runtime">
          <div className="dashboard-runtime-row">
            <span className="dashboard-runtime-icon"><Server size={20} /></span>
            <div>
              <strong>API health</strong>
              <small>{runtime ? (runtime.ok ? "Online" : "Offline") : "Checking…"} · {runtime?.checkedAt ?? ""}</small>
            </div>
            <button className="native-circle-button" onClick={checkRuntime} disabled={checking} aria-label="Refresh runtime">
              {checking ? <LoaderCircle className="spin" size={18} /> : <Activity size={18} />}
            </button>
          </div>
          <div className="dashboard-runtime-row">
            <span className="dashboard-runtime-icon"><ShieldCheck size={20} /></span>
            <div>
              <strong>Providers</strong>
              <small><NumberTicker value={data.providers.length} /> configured · {data.activeSession?.providerId ? "Active provider set" : "No active provider"}</small>
            </div>
          </div>
          <div className="dashboard-runtime-row">
            <span className="dashboard-runtime-icon"><Bot size={20} /></span>
            <div>
              <strong>Sessions</strong>
              <small><NumberTicker value={data.sessions.length} /> total · <NumberTicker value={data.projects.length} /> projects</small>
            </div>
          </div>
        </NativeCard>

        <NativeSheet open={creating} title="New project" onClose={() => setCreating(false)}>
          <label className="native-field"><span>Project name</span><input value={name} onChange={(e) => setName(e.target.value)} maxLength={80} placeholder="Inventory Android app" /></label>
          <label className="native-field"><span>Description</span><textarea value={description} onChange={(e) => setDescription(e.target.value)} maxLength={600} rows={4} placeholder="What should the agent understand about this workspace?" /></label>
          <button className="native-black-button" disabled={!name.trim() || busy} onClick={createProject}>
            {busy ? <LoaderCircle className="spin" size={17} /> : <Plus size={17} />} Create project
          </button>
        </NativeSheet>
      </div>
    </>
  );
}
