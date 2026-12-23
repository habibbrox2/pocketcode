"use client";

import { useEffect, useState } from "react";
import {
  ArrowDownToLine,
  Check,
  ChevronDown,
  CircleAlert,
  Edit3,
  KeyRound,
  LoaderCircle,
  LockKeyhole,
  Plus,
  Save,
  Smartphone,
} from "lucide-react";
import type { ProviderDTO, SessionDTO } from "@/lib/types";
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
          <button className="provider-select" onClick={() => onSelect(provider.id)} disabled={busy || session.status !== "idle"}><span className="provider-logo">{provider.protocol === "anthropic" ? "A" : "O"}</span><span><strong>{provider.name}</strong><small>{provider.model}</small></span>{session.providerId === provider.id ? <Check size={15} /> : <span className="use-label">USE</span>}</button>
          <div className="provider-card-foot"><span className={provider.lastTestStatus === "connected" ? "connected" : provider.lastTestStatus === "failed" ? "failed" : ""}><i />{provider.lastTestStatus === "connected" ? "Test passed" : provider.lastTestStatus === "failed" ? "Last test failed" : "Not verified"}</span><button onClick={() => onEdit(provider)}><Edit3 size={12} /> Edit</button></div>
          {provider.lastTestStatus === "failed" && provider.lastTestError && <p className="provider-test-error">{provider.lastTestError}</p>}
        </article>)}{!providers.length && <button className="first-provider" onClick={onAdd}><KeyRound size={22} /><strong>Connect custom provider</strong><span>Anthropic, hosted, or local OpenAI-compatible</span></button>}</div>
        {providers.length > 0 && <button className="add-provider-row" onClick={onAdd}><Plus size={14} /> Add another endpoint</button>}
      </section>
      <section className="settings-section session-settings">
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
