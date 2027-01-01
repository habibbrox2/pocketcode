"use client";

import * as React from "react";
import { useEffect, useState } from "react";
import {
  Archive, ArrowUpRight, BookOpen, CalendarDays, Check, ChevronRight, CircleAlert,
  FilePlus2, FolderGit2, Globe2, KeyRound, LoaderCircle, MapPin, Mic2, Network,
  Pencil, Pin, PinOff, PlugZap, Plus, Search, Server, Settings2, SlidersHorizontal, Trash2,
} from "lucide-react";
import { CONNECTOR_CATALOG, type DirectoryConnector } from "@/lib/connector-catalog";
import { apiFetch, parseApiResponse } from "@/lib/api-client";
import type { ConnectorDTO, ProjectDTO } from "@/lib/types";
import type { ScreenProps } from "./settings-screens";
import { NativeCard, NativeEmpty, NativeRow, NativeSectionLabel, NativeSheet, ScreenHeader } from "./screen-ui";

export function ProjectsScreen(props: ScreenProps) {
  const [query, setQuery] = useState("");
  const [creating, setCreating] = useState(false);
  const [name, setName] = useState("");
  const [description, setDescription] = useState("");
  const [busy, setBusy] = useState(false);
  const [editingProject, setEditingProject] = useState<ProjectDTO | null>(null);
  const [editName, setEditName] = useState("");
  const [editDescription, setEditDescription] = useState("");
  const projects = props.data.projects.filter((project) => `${project.name} ${project.description}`.toLowerCase().includes(query.toLowerCase()));
  const pinned = projects.filter((project) => project.isPinned);
  const togglePin = async (project: ProjectDTO) => {
    try {
      const result = await parseApiResponse(await apiFetch("/api/projects", { method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify({ id: project.id, isPinned: !project.isPinned }) }));
      const latest = await parseApiResponse<typeof props.data>(await apiFetch("/api/bootstrap"));
      props.onWorkspace(latest); props.notify(project.isPinned ? "Project unpinned" : "Project pinned");
      void result;
    } catch (error) { props.notify(error instanceof Error ? error.message : "Could not update project", true); }
  };
  const openProject = async (project: ProjectDTO) => {
    setBusy(true);
    try {
      const existing = props.data.sessions.find((session) => session.projectId === project.id);
      const result = await parseApiResponse<typeof props.data>(await apiFetch(existing ? `/api/bootstrap?sessionId=${existing.id}` : "/api/sessions", existing ? undefined : {
        method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ projectId: project.id, providerId: props.data.activeSession?.providerId }),
      }));
      props.onWorkspace(result); props.onBack(); props.notify(`Opened ${project.name}`);
    } catch (error) { props.notify(error instanceof Error ? error.message : "Could not open project", true); }
    finally { setBusy(false); }
  };
  const startEdit = (project: ProjectDTO) => { setEditingProject(project); setEditName(project.name); setEditDescription(project.description); };
  const saveEdit = async () => {
    if (!editingProject || !editName.trim()) return; setBusy(true);
    try {
      const result = await parseApiResponse<{ workspace: typeof props.data }>(await apiFetch("/api/projects", { method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify({ id: editingProject.id, name: editName.trim(), description: editDescription }) }));
      props.onWorkspace(result.workspace); setEditingProject(null); props.notify("Project updated");
    } catch (error) { props.notify(error instanceof Error ? error.message : "Could not update project", true); }
    finally { setBusy(false); }
  };
  const removeProject = async (project: ProjectDTO) => {
    if (!window.confirm(`Delete project "${project.name}"? Its files and sessions will be permanently removed.`)) return;
    setBusy(true);
    try {
      const result = await parseApiResponse<{ workspace: typeof props.data }>(await apiFetch(`/api/projects?id=${project.id}`, { method: "DELETE" }));
      props.onWorkspace(result.workspace); props.notify("Project deleted");
    } catch (error) { props.notify(error instanceof Error ? error.message : "Could not delete project", true); }
    finally { setBusy(false); }
  };
  const create = async () => {
    if (!name.trim()) return; setBusy(true);
    try {
      const result = await parseApiResponse<{ workspace: typeof props.data }>(await apiFetch("/api/projects", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ name, description, providerId: props.data.activeSession?.providerId }) }));
      props.onWorkspace(result.workspace); setCreating(false); setName(""); setDescription(""); props.onBack(); props.notify("Project and first session created");
    } catch (error) { props.notify(error instanceof Error ? error.message : "Could not create project", true); }
    finally { setBusy(false); }
  };
  const row = (project: ProjectDTO) => <NativeCard key={project.id} className="project-card"><button className="project-open" onClick={() => openProject(project)} disabled={busy}><span className="project-folder"><FolderGit2 size={22} /></span><span><strong>{project.name}</strong><small>{project.description}</small><em>{project.files.length} files · /{project.slug}</em></span><ChevronRight size={19} /></button><button className="project-pin" onClick={() => togglePin(project)} aria-label={project.isPinned ? "Unpin project" : "Pin project"}>{project.isPinned ? <PinOff size={16} /> : <Pin size={16} />}{project.isPinned ? "Unpin" : "Pin"}</button><button className="project-pin" onClick={() => startEdit(project)} disabled={busy} aria-label={`Edit ${project.name}`}><Pencil size={16} />Edit</button><button className="project-pin project-delete" onClick={() => removeProject(project)} disabled={busy} aria-label={`Delete ${project.name}`}><Trash2 size={16} />Delete</button></NativeCard>;
  return (
    <>
      <ScreenHeader title="Projects" onBack={props.onBack} action={<button className="native-circle-button" onClick={() => setCreating(true)} aria-label="New project"><Plus size={22} /></button>} />
      <div className="native-screen-scroll native-projects-screen">
        <div className="native-search"><Search size={20} /><input value={query} onChange={(event) => setQuery(event.target.value)} placeholder="Search projects" aria-label="Search projects" /></div>
        <NativeSectionLabel>Pinned</NativeSectionLabel>
        {pinned.length ? pinned.map(row) : <div className="native-pinned-empty"><Pin size={22} /><p>Pin projects you use often. They&apos;ll show here.</p></div>}
        <NativeSectionLabel>All projects · {projects.length}</NativeSectionLabel>
        <div className="project-list">{projects.map(row)}{!projects.length && <NativeEmpty icon={<Archive size={28} />} title="No projects found" description="Create a new project or change your search." />}</div>
        <button className="native-fab" onClick={() => setCreating(true)}><Plus size={20} /> New project</button>
        <NativeSheet open={creating} title="New project" onClose={() => setCreating(false)}>
          <label className="native-field"><span>Project name</span><input value={name} onChange={(event) => setName(event.target.value)} maxLength={80} placeholder="Inventory Android app" /></label>
          <label className="native-field"><span>Description</span><textarea value={description} onChange={(event) => setDescription(event.target.value)} maxLength={600} rows={4} placeholder="What should the agent understand about this workspace?" /></label>
          <div className="native-footnote"><FilePlus2 size={17} /><p>Creates a real virtual project with README, CLAUDE instructions, architecture notes, and a first session.</p></div>
          <button className="native-black-button" disabled={!name.trim() || busy} onClick={create}>{busy ? <LoaderCircle className="spin" size={17} /> : <Plus size={17} />} Create project</button>
        </NativeSheet>
        <NativeSheet open={Boolean(editingProject)} title="Edit project" onClose={() => setEditingProject(null)}>
          <label className="native-field"><span>Project name</span><input value={editName} onChange={(event) => setEditName(event.target.value)} maxLength={80} placeholder="Inventory Android app" /></label>
          <label className="native-field"><span>Description</span><textarea value={editDescription} onChange={(event) => setEditDescription(event.target.value)} maxLength={600} rows={4} placeholder="What should the agent understand about this workspace?" /></label>
          {editingProject && <p className="native-inline-note">/{editingProject.slug} · {editingProject.files.length} files</p>}
          <button className="native-black-button" disabled={!editName.trim() || busy} onClick={saveEdit}>{busy ? <LoaderCircle className="spin" size={17} /> : <Check size={17} />} Save changes</button>
        </NativeSheet>
      </div>
    </>
  );
}

type CatalogEntry = (typeof CONNECTOR_CATALOG)[number];

export function ConnectorsScreen(props: ScreenProps) {
  const [menu, setMenu] = useState(false);
  const [customOpen, setCustomOpen] = useState(false);
  const [editing, setEditing] = useState<ConnectorDTO | null>(null);
  const [selected, setSelected] = useState<ConnectorDTO | null>(null);
  const configured = props.data.connectors;
  const refresh = async () => props.onWorkspace(await parseApiResponse<typeof props.data>(await apiFetch("/api/bootstrap")));
  const test = async (connector: ConnectorDTO) => {
    try {
      const result = await parseApiResponse<{ connector: ConnectorDTO }>(await apiFetch("/api/connectors/test", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ id: connector.id }) }));
      await refresh(); props.notify(`Discovered ${result.connector.tools.length} remote tools`); void result;
    } catch (error) { await refresh(); props.notify(error instanceof Error ? error.message : "Discovery failed", true); }
  };
  const toggle = async (connector: ConnectorDTO, enabled: boolean) => {
    try { await parseApiResponse(await apiFetch("/api/connectors", { method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify({ id: connector.id, enabled }) })); await refresh(); }
    catch (error) { props.notify(error instanceof Error ? error.message : "Could not update connector", true); }
  };
  return (
    <>
      <ScreenHeader title="Connectors" onBack={props.onBack} action={<button className={`native-circle-button ${menu ? "selected" : ""}`} onClick={() => setMenu((value) => !value)} aria-label="Add connector"><Plus size={22} /></button>} />
      <div className="native-screen-scroll">
        {menu && <div className="connector-add-menu"><button onClick={() => { setMenu(false); props.onNavigate("connectorBrowse"); }}><BookOpen size={20} /> Browse connectors</button><button onClick={() => { setMenu(false); setEditing(null); setCustomOpen(true); }}><Plus size={20} /> Add custom connector</button></div>}
        <NativeCard><NativeRow icon={<Network size={22} />} title="Connector discovery" description="Show the authored connector directory and let the agent discover configured MCP tools." toggle={{ checked: props.data.preferences.connectorDiscovery, onChange: (value) => props.onPreference({ connectorDiscovery: value }) }} /></NativeCard>
        <NativeSectionLabel>On this device</NativeSectionLabel>
        <NativeCard><NativeRow icon={<MapPin size={22} />} title="Region metadata" description={props.data.preferences.locationMetadata ? props.data.preferences.deviceRegion : "Off. Enable coarse locale and timezone sharing in Privacy."} onClick={() => props.onNavigate("privacy")} value="Privacy" /><NativeRow icon={<Mic2 size={22} />} title="Voice and dictation" description="Speech recognition availability depends on the Android WebView or browser." onClick={() => props.onNavigate("voice")} value="Settings" /></NativeCard>
        <NativeSectionLabel>Configured MCP connectors · {configured.length}</NativeSectionLabel>
        {configured.map((connector) => <NativeCard key={connector.id} className="configured-connector"><button className="connector-config-main" onClick={() => setSelected(connector)}><span className="connector-server-icon"><Server size={21} /></span><span><strong>{connector.name}</strong><small>{connector.url}</small><em className={connector.status}>{connector.status === "connected" ? `${connector.tools.length} tools discovered` : connector.status === "failed" ? connector.lastError : "Discovery required"}</em></span><ChevronRight size={18} /></button><footer><button onClick={() => test(connector)}><PlugZap size={15} /> Test & discover</button><NativeRow title={connector.enabled ? "Enabled" : "Disabled"} toggle={{ checked: connector.enabled, onChange: (value) => toggle(connector, value) }} /></footer></NativeCard>)
        }{!configured.length && <NativeEmpty icon={<Network size={28} />} title="No custom connectors" description="Browse integration requirements or add a real streamable-HTTP MCP endpoint." />}
        {props.data.preferences.connectorDiscovery && <button className="native-outline-button" onClick={() => props.onNavigate("connectorBrowse")}><BookOpen size={17} /> Browse connector directory</button>}
        <CustomConnectorSheet open={customOpen} connector={editing} onClose={() => setCustomOpen(false)} onSaved={async () => { await refresh(); setCustomOpen(false); props.notify("Connector saved. Test discovery before using its tools."); }} notify={props.notify} />
        <ConnectorDetailSheet connector={selected} onClose={() => setSelected(null)} onEdit={() => { if (selected) { setEditing(selected); setSelected(null); setCustomOpen(true); } }} onDelete={async () => { if (!selected || !window.confirm(`Delete ${selected.name}?`)) return; try { await parseApiResponse(await apiFetch(`/api/connectors?id=${selected.id}`, { method: "DELETE" })); await refresh(); setSelected(null); props.notify("Connector deleted"); } catch (error) { props.notify(error instanceof Error ? error.message : "Delete failed", true); } }} />
      </div>
    </>
  );
}

/** Accept either a bare authorization code or the full redirect URL. */
function extractOAuthCode(value: string): string {
  const trimmed = value.trim();
  try {
    const url = new URL(trimmed);
    return url.searchParams.get("code") ?? trimmed;
  } catch {
    return trimmed;
  }
}

export function ConnectorBrowseScreen(props: ScreenProps) {
  const [query, setQuery] = useState("");
  const [category, setCategory] = useState("All");
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [directory, setDirectory] = useState<{ connectors: DirectoryConnector[]; registryOk: boolean; registryError: string | null; fetchedAt: string } | null>(null);
  const [selected, setSelected] = useState<DirectoryConnector | null>(null);
  const [customOpen, setCustomOpen] = useState(false);
  const [oauthCode, setOAuthCode] = useState("");
  const [oauthExchanging, setOAuthExchanging] = useState(false);
  const [oauthStarting, setOAuthStarting] = useState(false);
  const [oauthSession, setOAuthSession] = useState<{
    authorizationUrl: string;
    codeVerifier: string;
    clientId: string;
    tokenEndpoint: string;
    redirectUri: string;
    endpoint: string;
    connector: DirectoryConnector;
  } | null>(null);

  // Load directory from API on mount
  useEffect(() => {
    let cancelled = false;
    apiFetch("/api/connectors/catalog?refresh=1")
      .then((response) => parseApiResponse<{ connectors: DirectoryConnector[]; registryOk: boolean; registryError: string | null; fetchedAt: string }>(response))
      .then((directory) => {
        if (cancelled) return;
        setDirectory(directory);
        setLoading(false);
      })
      .catch((error: unknown) => {
        if (cancelled) return;
        setError(error instanceof Error ? error.message : "Could not fetch connector catalog");
        setLoading(false);
      });
    return () => { cancelled = true; };
  }, []);
  
  const DIRECTORY_CATALOG = directory?.connectors || CONNECTOR_CATALOG;
  const categories = ["All", ...Array.from(new Set(DIRECTORY_CATALOG.map((item) => item.category)))];
  const filtered = DIRECTORY_CATALOG.filter((item) => (category === "All" || item.category === category) && `${item.name} ${item.description}`.toLowerCase().includes(query.toLowerCase()));
  
  const startOAuth = async (connector: DirectoryConnector) => {
    if (!connector.url) {
      props.notify("This catalog entry has no MCP endpoint URL. Add it as a custom connector with a bearer token instead.", true);
      return;
    }
    setOAuthStarting(true);
    try {
      const started = await parseApiResponse<{
        authorizationUrl: string;
        codeVerifier: string;
        clientId: string;
        tokenEndpoint: string;
        redirectUri: string;
        endpoint: string;
      }>(await apiFetch("/api/connectors/oauth", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ action: "start", endpoint: connector.url }),
      }));
      setOAuthSession({ ...started, connector });
      setOAuthCode("");
      window.open(started.authorizationUrl, "_blank", "noopener,noreferrer");
    } catch (error) {
      props.notify(`OAuth start failed: ${error instanceof Error ? error.message : error}`, true);
    } finally {
      setOAuthStarting(false);
    }
  };

  const completeOAuth = async () => {
    if (!oauthSession || !oauthCode.trim()) return;
    setOAuthExchanging(true);
    try {
      await parseApiResponse(await apiFetch("/api/connectors/oauth", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          action: "complete",
          code: extractOAuthCode(oauthCode),
          codeVerifier: oauthSession.codeVerifier,
          clientId: oauthSession.clientId,
          tokenEndpoint: oauthSession.tokenEndpoint,
          redirectUri: oauthSession.redirectUri,
          endpoint: oauthSession.endpoint,
          name: oauthSession.connector.name,
          description: oauthSession.connector.description,
          category: oauthSession.connector.category,
        }),
      }));
      props.onWorkspace(await parseApiResponse<typeof props.data>(await apiFetch("/api/bootstrap")));
      props.notify("Connector added via OAuth. Open Connectors to test discovery.");
      setOAuthSession(null);
      setOAuthCode("");
      setSelected(null);
    } catch (error) {
      props.notify(`OAuth exchange failed: ${error instanceof Error ? error.message : error}`, true);
    } finally {
      setOAuthExchanging(false);
    }
  };
  
  return (
    <>
      <ScreenHeader title="Browse connectors" onBack={props.onBack} action={<SlidersHorizontal size={21} />} />
      <div className="native-screen-scroll">
        <div className="native-search"><Search size={20} /><input value={query} onChange={(event) => setQuery(event.target.value)} placeholder="Search connectors" aria-label="Search connectors" /></div>
        {loading ? <div>Loading connector catalog...</div> : error ? <div className="error">{error}</div> : null}
        <NativeCard className="connector-catalog">
          {filtered.map((item) => (
            <button key={item.id} onClick={() => setSelected(item)}>
              <span className="catalog-mark" style={{ background: `${item.color}16`, color: item.color }}>{item.mark}</span>
              <span>
                <strong>{item.name}{item.interactive && <em>Interactive</em>}</strong>
                <small>{item.description}</small>
              </span>
              <ChevronRight size={18} />
            </button>
          ))}
          {!filtered.length && <NativeEmpty icon={<Search size={26} />} title="No connectors found" description="Try another category or search phrase." />}
        </NativeCard>
        <p className="native-inline-note">Catalog entries explain integration requirements. Selecting one never claims an OAuth connection. Add a trusted MCP endpoint to perform real discovery and tool calls.</p>
      </div>
      <NativeSheet open={Boolean(selected)} title={selected?.name ?? "Connector"} onClose={() => setSelected(null)}>
        {selected && (
          <>
            <div className="catalog-detail-mark" style={{ background: `${selected.color}16`, color: selected.color }}>{selected.mark}</div>
            <p className="native-sheet-copy">{selected.description}</p>
            <div className="catalog-requirement"><KeyRound size={18} /><span><strong>Connection requirement</strong><small>{selected.auth}</small></span></div>
            <a className="native-outline-button" href={selected.docs} target="_blank" rel="noreferrer"><Globe2 size={17} /> Official integration documentation <ArrowUpRight size={15} /></a>
            {selected.url ? (
              <button className="native-black-button" onClick={() => startOAuth(selected)} disabled={oauthStarting}>{oauthStarting ? <LoaderCircle className="spin" size={17} /> : <Plus size={17} />} {oauthStarting ? "Starting OAuth…" : "Connect via OAuth"}</button>
            ) : (
              <button className="native-black-button" onClick={() => setCustomOpen(true)}><Plus size={17} /> Add as custom connector</button>
            )}
            <p className="native-inline-note">You are responsible for the bridge&apos;s permissions and trustworthiness. Pocket Harness validates the actual MCP handshake and tools/list response.</p>
          </>
        )}
      </NativeSheet>
      <NativeSheet open={Boolean(oauthSession)} title="Complete OAuth" onClose={() => { if (!oauthExchanging) { setOAuthSession(null); setOAuthCode(""); } }}>
        <p className="native-sheet-copy">A browser tab opened the authorization page for {oauthSession?.connector.name}. Approve access there, then paste the authorization code (or the full redirect URL) here to finish connecting. The access token is exchanged and stored encrypted on the server — it never passes through this form.</p>
        {oauthSession && <a className="native-outline-button" href={oauthSession.authorizationUrl} target="_blank" rel="noreferrer">Reopen authorization page <ArrowUpRight size={15} /></a>}
        <label className="native-field"><span>Authorization code</span><textarea value={oauthCode} onChange={(event) => setOAuthCode(event.target.value)} placeholder="Paste the authorization code or redirect URL here" rows={4} /></label>
        <button className="native-black-button" onClick={completeOAuth} disabled={oauthExchanging || !oauthCode.trim()}>{oauthExchanging ? <LoaderCircle className="spin" size={17} /> : <Check size={17} />} Complete OAuth</button>
      </NativeSheet>
      <CustomConnectorSheet open={customOpen} connector={null} preset={selected} onClose={() => setCustomOpen(false)} onSaved={async () => { props.onWorkspace(await parseApiResponse<typeof props.data>(await apiFetch("/api/bootstrap"))); setCustomOpen(false); setSelected(null); props.notify("Connector saved. Open Connectors to test discovery."); }} notify={props.notify} />
    </>
  );
}

function CustomConnectorSheet({ open, connector, preset, onClose, onSaved, notify }: { open: boolean; connector: ConnectorDTO | null; preset?: DirectoryConnector | null; onClose: () => void; onSaved: () => void; notify: ScreenProps["notify"] }) {
  const [name, setName] = useState("");
  const [url, setUrl] = useState("");
  const [token, setToken] = useState("");
  const [busy, setBusy] = useState(false);
  // Reset the form when a new editing session opens (render-phase adjustment,
  // per React docs, instead of syncing props in an effect). The token field
  // always starts empty: a saved token is never prefilled, and leaving it
  // blank keeps the existing credential on edit.
  const sessionKey = open ? `${connector?.id ?? `new:${preset?.id ?? "blank"}`}` : null;
  const [activeSession, setActiveSession] = useState<string | null>(null);
  if (sessionKey !== null && sessionKey !== activeSession) {
    setActiveSession(sessionKey);
    setName(connector?.name ?? preset?.name ?? "");
    setUrl(connector?.url ?? preset?.url ?? "");
    setToken("");
  }

  const save = async () => {
    if (!name.trim() || !url.trim()) return; setBusy(true);
    try {
      await parseApiResponse(await apiFetch("/api/connectors", {
        method: connector ? "PATCH" : "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ id: connector?.id, name: name.trim(), url: url.trim(), token: token.trim(), category: preset?.category ?? connector?.category ?? "Custom", description: preset?.description ?? connector?.description }),
      }));
      onSaved();
    } catch (error) { notify(error instanceof Error ? error.message : "Could not save connector", true); }
    finally { setBusy(false); }
  };

  return (
    <NativeSheet open={open} title={connector ? "Edit custom connector" : "Add custom MCP connector"} onClose={onClose}>
      <label className="native-field"><span>Display name</span><input value={name} onChange={(event) => setName(event.target.value)} placeholder="My GitHub MCP" /></label>
      <label className="native-field"><span>Streamable HTTP MCP endpoint</span><input value={url} onChange={(event) => setUrl(event.target.value)} placeholder="https://example.com/mcp" inputMode="url" /></label>
      <label className="native-field"><span>Bearer token {connector?.hasToken && <small>Saved {connector.keyHint}; blank keeps it</small>}</span><input type="password" value={token} onChange={(event) => setToken(event.target.value)} placeholder="Optional for keyless local servers" autoComplete="off" /></label>
      <div className="native-footnote"><CircleAlert size={17} /><p>The server must implement initialize and tools/list over JSON-RPC 2.0. Saving does not mark it connected; run Test & discover. For OAuth providers, use Connect via OAuth in Browse connectors instead.</p></div>
      <button className="native-black-button" onClick={save} disabled={busy || !name.trim() || !url.trim()}>{busy ? <LoaderCircle className="spin" size={17} /> : <Check size={17} />} Save connector</button>
    </NativeSheet>
  );
}

function ConnectorDetailSheet({ connector, onClose, onEdit, onDelete }: { connector: ConnectorDTO | null; onClose: () => void; onEdit: () => void; onDelete: () => void }) {
  if (!connector) return null;
  return (
    <NativeSheet open={true} title={connector.name} onClose={onClose}>
      <React.Fragment>
        <p className="native-sheet-copy">{connector.url}</p>
        <div className={`connector-status-box ${connector.status}`}><PlugZap size={19} /><span><strong>{connector.status.replaceAll("_", " ")}</strong><small>{connector.lastError ?? (connector.lastTestedAt ? `Last tested ${new Date(connector.lastTestedAt).toLocaleString()}` : "Run discovery to verify this endpoint")}</small></span></div>
        <h3 className="native-subheading">Discovered tools · {connector.tools.length}</h3>
        <div className="discovered-tools">
          {connector.tools.map((tool) => <details key={tool.name}><summary><Settings2 size={15} /><span>{tool.name}</span><em>{tool.readOnly ? "READ" : "APPROVAL"}</em></summary><p>{tool.description}</p><pre>{JSON.stringify(tool.inputSchema, null, 2)}</pre></details>)}
          {!connector.tools.length && <p>No tools discovered yet.</p>}
        </div>
        <button className="native-outline-button" onClick={onEdit}><Settings2 size={16} /> Edit endpoint</button>
        <button className="native-danger-text" onClick={onDelete}><Trash2 size={16} /> Delete connector</button>
      </React.Fragment>
    </NativeSheet>
  );
}