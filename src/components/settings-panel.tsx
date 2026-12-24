"use client";

import { useEffect, useState } from "react";
import {
  ArrowDownToLine,
  Brain,
  Check,
  ChevronDown,
  CircleAlert,
  Edit3,
  KeyRound,
  Brain,
  Flame,
  LockKeyhole,
  Plus,
  Globe2,
  Save,
  Smartphone,
  Sparkles,
  Globe2,
  Layers,
  Bot,
  Code2,
  Cloud,
} from "lucide-react";
import type { ProviderDTO, SessionDTO, McpServerDTO, McpTool } from "@/lib/types";
import { apiUrl } from "@/lib/api-client";

export function SettingsPanel({
  providers,
  session,
  busy,
  onAdd,
  onEdit,
  onSelect,
  onUpdateSession,
}: {
  providers: ProviderDTO[];
  session: SessionDTO;
  busy: boolean;
  onAdd: () => void;
  onEdit: (provider: ProviderDTO) => void;
  onSelect: (id: string) => void;
  onUpdateSession: (values: { maxSteps: number; systemPrompt: string }) => void;
}) {
  const [maxSteps, setMaxSteps] = useState(session.maxSteps);
  const [systemPrompt, setSystemPrompt] = useState(session.systemPrompt);
  useEffect(() => { setMaxSteps(session.maxSteps); setSystemPrompt(session.systemPrompt); }, [session.id, session.maxSteps, session.systemPrompt]);
  const sessionDirty = maxSteps !== session.maxSteps || systemPrompt !== session.systemPrompt;
  return (
    <div className="settings-panel">
      <section className="settings-section">
        <div className="settings-title"><span>MODEL PROVIDER</span><button className="icon-button small-icon" onClick={onAdd} aria-label="Add provider"><Plus size={16} /></button></div>
        <div className="provider-list">{providers.map((provider) => <article key={provider.id} className={session.providerId === provider.id ? "selected" : ""}>
          <button className="provider-select" onClick={() => onSelect(provider.id)} disabled={busy || session.status !== "idle"}><span className="provider-logo">{provider.protocol === "anthropic" ? <Brain size={16} /> : provider.protocol === "openai" ? <Sparkles size={16} /> : provider.protocol === "google" ? <Globe2 size={16} /> : provider.protocol === "openrouter" ? <Layers size={16} /> : provider.protocol === "groq" ? <Zap size={16} /> : provider.protocol === "mistral" ? <Bot size={16} /> : provider.protocol === "xai" ? <Code2 size={16} /> : <Cloud size={16} />}</span><span><strong>{provider.name}</strong><small>{provider.model}</small></span>{session.providerId === provider.id ? <Check size={15} /> : <span className="use-label">USE</span>}</button>
          <div className="provider-card-foot"><span className={provider.lastTestStatus === "connected" ? "connected" : provider.lastTestStatus === "failed" ? "failed" : ""}><i />{provider.lastTestStatus === "connected" ? "Test passed" : provider.lastTestStatus === "failed" ? "Last test failed" : "Not verified"}</span><button onClick={() => onEdit(provider)}><Edit3 size={12} /> Edit</button></div>
          {provider.lastTestStatus === "failed" && provider.lastTestError && <p className="provider-test-error">{provider.lastTestError}</p>}
        </article>)}{!providers.length && <button className="first-provider" onClick={onAdd}><KeyRound size={22} /><strong>Connect custom provider</strong><span>Anthropic, hosted, or local OpenAI-compatible</span></button>}</div>
        {providers.length > 0 && <button className="add-provider-row" onClick={onAdd}><Plus size={14} /> Add another endpoint</button>}
      </section>
      <section className="settings-section mcp-settings">
        <div className="settings-title"><span>MCP SERVERS</span></div>
        {mcpServers.length === 0 ? (
          <p className="empty-state">No MCP servers configured. Add a server to discover tools and integrate external services.</p>
        ) : (
          <div className="mcp-server-list">
            {mcpServers.map((server) => (
              <div key={server.id} className="mcp-server-card">
                <div className="mcp-server-header">
                  <span className="mcp-server-logo">{server.transport === "http" ? <Globe2 size={16} /> : server.transport === "sse" ? <Zap size={16} /> : server.transport === "stdio" ? <Code2 size={16} /> : <Layers size={16} />}</span>
                  <div>
                    <strong>{server.name}</strong>
                    <small>{server.url}</small>
                  </div>
                  <button className="button button-ghost small toggle-mcp" onClick={() => setMcpServerOpen(!mcpServerOpen)}>&times;</button>
                </div>
                <div className="mcp-server-status {server.isConnected ? "connected" : "disconnected"}">
                  {server.isConnected ? <Check size={12} /> : <X size={12} />}
                  {server.lastError && <span>{server.lastError}</span>}
                </div>
                <div className="mcp-server-tools">
                  <strong>Tools:</strong> {server.advertisedTools.length > 0 ? server.advertisedTools.map((tool) => <span key={tool.name} className="mcp-tool-tag">{tool.name}</span>) : <span>No tools advertised</span>}
                </div>
              </div>
            ))}
          </div>
        )}
        <div className="mcp-actions">
          <button className="button button-ghost small" onClick={() => setMcpServerOpen(true)}>Add MCP Server</button>
          <button className="button button-ghost small" onClick={() => import("@/lib/mcp-services").then((m) => m.mcpListTools("default"))}>Refresh Tools</button>
        </div>
      </section>
      {/* MCP Server Add/Edit Modal */}
      <div className="mcp-modal{ mcpServerOpen ? " open" : "" }" onClick={e => e.target.className === "mcp-modal" && setMcpServerOpen(false)}>
        <div className="mcp-modal-content" onClick={e => e.stopPropagation()}>
          <h3>{mcpServerEditing ? "Edit MCP Server" : "Add MCP Server"}</h3>
          <form className="mcp-form" onSubmit={async (e) => {
            e.preventDefault();
            setMcpAddingServer(true);
            try {
              const form = new FormData(e.target);
              const server = {
                id: form.get("id") || crypto.randomUUID(),
                name: form.get("name") || "",
                url: form.get("url") || "",
                transport: form.get("transport") || "http",
                authToken: form.get("authToken") || null,
                headers: form.getAll("headers").reduce((acc, header) => {
                  const [key, value] = header.split(":");
                  if (key && value) acc[key.trim()] = value.trim();
                  return acc;
                }, {} as Record<string, string>),
              };
              if (mcpServerEditing) {
                await import("@/lib/mcp-services").then((mod) => mod.mcpAddServer(server));
              } else {
                await import("@/lib/mcp-services").then((mod) => mod.mcpAddServer(server));
              }
              setMcpServerEditing(null);
              setMcpServerOpen(false);
              setMcpServers((current) => {
                const idx = current.findIndex((s) => s.id === server.id);
                if (idx >= 0) current[idx] = server;
                else current.push(server);
                return current;
              });
            } catch (err) {
              alert(err instanceof Error ? err.message : "Failed to add MCP server");
            } finally {
              setMcpAddingServer(false);
            }
          }}>
            <input type="hidden" name="id" defaultValue={mcpServerEditing ? mcpServerEditing.id : ""} />
            <div className="form-row">
              <label>Name <span className="required">*</span></label>
              <input type="text" name="name" defaultValue={mcpServerEditing ? mcpServerEditing.name || ""} required />
            </div>
            <div className="form-row">
              <label>URL <span className="required">*</span></label>
              <input type="url" name="url" defaultValue={mcpServerEditing ? mcpServerEditing.url || ""} required />
            </div>
            <div className="form-row">
              <label>Transport</label>
              <select name="transport">
                <option value="http" {(mcpServerEditing?.transport || "http") === "http" && "selected"}>HTTP</option>
                <option value="sse" {(mcpServerEditing?.transport || "http") === "sse" && "selected"}>SSE</option>
                <option value="stdio" {(mcpServerEditing?.transport || "http") === "stdio" && "selected"}>STDIO</option>
                <option value="ws" {(mcpServerEditing?.transport || "http") === "ws" && "selected"}>WebSocket</option>
              </select>
            </div>
            <div className="form-row">
              <label>Auth Token</label>
              <input type="password" name="authToken" defaultValue={mcpServerEditing ? mcpServerEditing.authToken || ""} placeholder="Optional API key or token" aria-label="Authentication token" />
            </div>
            <div className="form-row">
              <label>DSN <span className="required">*</span></label>
              <input type="text" name="dsn" defaultValue={mcpServerEditing ? mcpServerEditing.dsn || ""} required placeholder="https://abc123@sentry.io/123" aria-label="Sentry DSN" />
            </div>
            <div className="form-row">
              <label>Project</label>
              <input type="text" name="project" defaultValue={mcpServerEditing ? mcpServerEditing.project || ""} placeholder="my-project" aria-label="Project name" />
            </div>
            <div className="form-row">
              <label>Tags (comma-separated)</label>
              <input type="text" name="tags" defaultValue={mcpServerEditing ? mcpServerEditing.tags ? Object.keys(mcpServerEditing.tags).join(", ") : ""} placeholder="bug,frontend,back-end" aria-label="Tags (comma-separated)" />
            </div>
            <div className="form-row">
              <label>Custom Headers (one per line)</label>
              <textarea name="headers" rows={3} placeholder="Authorization: Bearer token\nX-Custom-Header: value" defaultValue={mcpServerEditing ? Object.entries(mcpServerEditing.headers || {}).map(([k, v]) => `${k}: ${v}`).join("\n") || ""} aria-label="Custom headers" /></textarea>
            </div>
            <div className="form-actions">
              <button type="submit" disabled={mcpAddingServer}>{mcpAddingServer ? "Adding..." : "Save Server"}</button>
              <button type="button" onClick={() => { setMcpServerEditing(null); setMcpServerOpen(false); }}>Cancel</button>
            </div>
          </form>
        </div>
      </div>
      {/* MCP Server Overlay */}
      <div className="mcp-overlay{ mcpServerOpen ? " active" : "" }" onClick={setMcpServerOpen(false)}></div>
      {mcpServerEditing && <div className="mcp-server-toast">Editing server: {mcpServerEditing.name}</div>}
      <section className="settings-section session-settings">
        <div className="settings-title"><span>SESSION HARNESS</span>{sessionDirty && <i>UNSAVED</i>}</div>
        <div className="settings-title"><span>SESSION HARNESS</span>{sessionDirty && <i>UNSAVED</i>}</div>
        <label><span>Model step budget <small>1–30 calls</small></span><div className="step-input"><input type="range" min={1} max={30} value={maxSteps} onChange={(event) => setMaxSteps(Number(event.target.value))} /><input type="number" min={1} max={30} value={maxSteps} onChange={(event) => setMaxSteps(Number(event.target.value))} /></div></label>
        <label><span>System instructions</span><textarea value={systemPrompt} onChange={(event) => setSystemPrompt(event.target.value)} rows={7} maxLength={20000} /></label>
        <button className="button button-ghost small full-button" disabled={!sessionDirty || busy || session.status !== "idle"} onClick={() => onUpdateSession({ maxSteps, systemPrompt })}>{busy ? <LoaderCircle className="spin" size={14} /> : <Save size={14} />} Save session controls</button>
      </section>
      <section className="settings-section export-section">
        <div className="settings-title"><span>TAKE YOUR WORK</span></div>
        <p>Export the real transcript, tool payloads, run journal, and current project files.</p>
        <div><a className="button button-ghost small" href={apiUrl(`/api/export?sessionId=${session.id}&format=markdown`)}><ArrowDownToLine size={14} /> Markdown</a><a className="button button-ghost small" href={apiUrl(`/api/export?sessionId=${session.id}&format=json`)}><ArrowDownToLine size={14} /> JSON</a></div>
      </section>
      <details className="native-details"><summary><Smartphone size={15} /><span>Android shell</span><ChevronDown size={14} /></summary><div><p>The app ships the interface locally. Set your Pocket Code server URL in <strong>More → App</strong>, or build with <code>NEXT_PUBLIC_API_BASE_URL</code> set.</p><pre>npx cap sync android{`\n`}npx cap open android</pre><small>Build and device-test in Android Studio. No APK or emulator result is claimed by this web workspace.</small></div></details>
      <div className="settings-security"><LockKeyhole size={15} /><span>Credentials are encrypted server-side. Tool writes require your approval.</span></div>
      {session.status !== "idle" && <div className="settings-locked"><CircleAlert size={14} /> Settings unlock when the current run is resolved.</div>}
    </div>
  );
}
