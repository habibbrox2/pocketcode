"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import {
  Activity, AppWindow, ArrowDownToLine, ArrowUpRight, AudioLines, BellRing, BookOpen,
  Bot, Brain, Check, ChevronRight, CircleAlert, Cloud, Code2, Copy, Database, FileCode2,
  Files, Globe2, KeyRound, Languages, LoaderCircle, LockKeyhole, MapPin, MemoryStick,
  MessageSquare, Mic2, Network, Plus, Search, Server, Settings2, Share2, ShieldCheck,
  SlidersHorizontal, Smartphone, Sparkles, Terminal, Trash2, Video, Wrench,
} from "lucide-react";
import type { AppPreferences } from "@/lib/app-preferences";
import { apiFetch, getApiBase, parseApiResponse, readJsonBody } from "@/lib/api-client";
import { Capacitor } from "@capacitor/core";
import { isDeviceSpeechAvailable, speakDeviceText, stopDeviceSpeech } from "@/lib/device-speech";
import { deviceBackupAvailable } from "@/lib/device-backup";
import { hasActiveRunInWorkspace } from "@/lib/device-backup-flow";
import type { AutomationScheduleDTO, BootstrapDTO, MemoryDTO } from "@/lib/types";
import { NativeCard, NativeEmpty, NativeRow, NativeSectionLabel, NativeSheet, ScreenHeader, type MobileScreen } from "./screen-ui";
import { DeviceBackupCard } from "./device-backup";
import { VideoRecorder } from "./video-recorder";

export type ScreenProps = {
  data: BootstrapDTO;
  onBack: () => void;
  onNavigate: (screen: MobileScreen) => void;
  onPreference: (values: Partial<AppPreferences>) => Promise<boolean>;
  onWorkspace: (workspace: BootstrapDTO) => void;
  onOpenProvider: () => void;
  onChangeServer: () => void;
  notify: (message: string, error?: boolean) => void;
};

const links: Array<{ screen: MobileScreen; title: string; description: string; icon: typeof Bot }> = [
  { screen: "personalize", title: "Your Claude", description: "Global instructions and user-approved memory", icon: Brain },
  { screen: "capabilities", title: "Capabilities", description: "Web tools, files, network egress, and retries", icon: SlidersHorizontal },
  { screen: "voice", title: "Voice and dictation", description: "Speech presets, language, speed, and approvals", icon: AudioLines },
  { screen: "connectors", title: "Connectors", description: "Discover and operate custom MCP services", icon: Network },
  { screen: "projects", title: "Projects", description: "Create, pin, search, and open workspaces", icon: Files },
  { screen: "app", title: "App", description: "Haptics, full screen, and app lock", icon: Smartphone },
  { screen: "privacy", title: "Privacy", description: "Context history, region metadata, and stored sessions", icon: ShieldCheck },
  { screen: "sharing", title: "Sharing", description: "Export or share the real session journal", icon: Share2 },
  { screen: "licenses", title: "Licenses", description: "Open-source software used by Pocket Harness", icon: BookOpen },
  { screen: "about", title: "About and boundaries", description: "Version, native setup, and execution limitations", icon: CircleAlert },
];

export function MoreScreen(props: ScreenProps) {
  const [query, setQuery] = useState("");
  const [recorderOpen, setRecorderOpen] = useState(false);
  const filtered = links.filter((link) => `${link.title} ${link.description}`.toLowerCase().includes(query.toLowerCase()));
  const session = props.data.activeSession;
  return <><ScreenHeader title="More" onBack={props.onBack} close />
    <div className="native-screen-scroll native-more-screen">
      <div className="native-search"><Search size={20} /><input value={query} onChange={(event) => setQuery(event.target.value)} placeholder="Search settings and screens" aria-label="Search settings and screens" /></div>
      {!query && <NativeCard className="native-account-card"><span className="native-account-mark">P</span><div><span>POCKET HARNESS</span><h2>Your coding workspace</h2><p>{props.data.projects.length} projects · {props.data.sessions.length} sessions · {props.data.providers.length} providers</p></div></NativeCard>}
      {!query && <div className="native-quick-grid"><button onClick={() => props.onNavigate("voice")}><Mic2 size={22} /><span>Voice</span></button><button onClick={() => setRecorderOpen(true)}><Video size={22} /><span>Record</span></button><button onClick={() => props.onNavigate("memory")}><Brain size={22} /><span>Memory</span></button><button onClick={() => props.onNavigate("projects")}><Files size={22} /><span>Projects</span></button></div>}
      {!query && <NativeCard><NativeRow icon={<Globe2 size={21} />} title="Web search" description="Expose real research tools when network egress is enabled" toggle={{ checked: props.data.preferences.webSearch, onChange: (value) => props.onPreference({ webSearch: value }) }} /><NativeRow icon={<Brain size={21} />} title="Memory" description="Include visible saved memory in provider context" toggle={{ checked: props.data.preferences.memoryEnabled, onChange: (value) => props.onPreference({ memoryEnabled: value }) }} /></NativeCard>}
      <NativeCard className="native-link-list">{filtered.map((link) => { const Icon = link.icon; return <NativeRow key={link.screen} icon={<Icon size={21} />} title={link.title} description={link.description} onClick={() => props.onNavigate(link.screen)} />; })}{!filtered.length && <NativeEmpty icon={<Search size={25} />} title="No matching screen" description="Try voice, privacy, projects, connectors, or capabilities." />}</NativeCard>
      <NativeCard><NativeRow icon={<KeyRound size={21} />} title="Custom model providers" description={props.data.providers.length ? `${props.data.providers.length} saved endpoint${props.data.providers.length === 1 ? "" : "s"}` : "Connect Anthropic or OpenAI-compatible"} onClick={props.onOpenProvider} /><NativeRow icon={<Activity size={21} />} title="Current session" description={session ? `${session.title} · ${session.status.replaceAll("_", " ")}` : "No session"} value={session?.model} /></NativeCard>
      <p className="native-version">POCKET HARNESS 1.0 · UNOFFICIAL · CAPACITOR ANDROID</p>
      <VideoRecorder open={recorderOpen} onClose={() => setRecorderOpen(false)} notify={props.notify} />
    </div></>;
}

export function AppScreen(props: ScreenProps) {
  const p = props.data.preferences;
  const [nativeAvailable, setNativeAvailable] = useState(false);
  useEffect(() => { setNativeAvailable(Capacitor.isNativePlatform()); }, []);
  return <><ScreenHeader title="App" onBack={props.onBack} /><div className="native-screen-scroll">
    <NativeSectionLabel>Startup and feedback</NativeSectionLabel>
    <NativeCard><NativeRow title="Haptic feedback" description="Vibrate on native navigation and approval actions" toggle={{ checked: p.haptics, onChange: (value) => props.onPreference({ haptics: value }) }} /><NativeRow title="Always full screen in chats and sessions" description="Hides the bottom tab bar. The More menu still opens every section." toggle={{ checked: p.fullScreen, onChange: (value) => props.onPreference({ fullScreen: value }) }} /></NativeCard>
    <NativeSectionLabel>Security</NativeSectionLabel>
    <NativeCard><NativeRow icon={<LockKeyhole size={21} />} title="App lock" description={nativeAvailable ? "Require Android biometric or device credential authentication on launch and resume" : "Available in the Android shell. Browser preview cannot invoke device unlock."} toggle={{ checked: p.appLock, disabled: !nativeAvailable, onChange: (value) => props.onPreference({ appLock: value }) }} /></NativeCard>
    <NativeSectionLabel>Native integration</NativeSectionLabel>
    <NativeCard><NativeRow icon={<Server size={21} />} title="Pocket Code server" description={getApiBase() || "Same origin as this page"} value="Change" onClick={props.onChangeServer} /></NativeCard>
    <NativeCard className="native-info-card"><Smartphone size={24} /><h3>One live workspace, two shells</h3><p>The Capacitor activity and installable PWA use the same provider connections, sessions, files, and settings. Hardware back closes sheets first, then screens and tabs.</p><a href="/ANDROID.md" target="_blank">Read Android setup <ArrowUpRight size={16} /></a></NativeCard>
  </div></>;
}

export function CapabilitiesScreen(props: ScreenProps) {
  const p = props.data.preferences;
  return <><ScreenHeader title="Capabilities" onBack={props.onBack} /><div className="native-screen-scroll">
    <NativeCard><NativeRow icon={<Globe2 size={22} />} title="Web search" description="Expose real DuckDuckGo result search and page-fetch tools. Remote availability and markup can vary." toggle={{ checked: p.webSearch, onChange: (value) => props.onPreference({ webSearch: value }) }} /><NativeRow icon={<Terminal size={22} />} title="CodeSandbox sandbox" description={props.data.integrations.codeSandboxConfigured ? "Run approved shell commands in an isolated CodeSandbox VM with project files synced" : "Unavailable: set CSB_API_KEY on the backend"} toggle={{ checked: p.codeSandbox, disabled: !props.data.integrations.codeSandboxConfigured, onChange: (value) => props.onPreference({ codeSandbox: value }) }} /><NativeRow icon={<Activity size={22} />} title="Inline visualizations" description="Render chart-spec code blocks as accessible local charts in assistant responses." toggle={{ checked: p.inlineVisualizations, onChange: (value) => props.onPreference({ inlineVisualizations: value }) }} /><NativeRow icon={<FileCode2 size={22} />} title="Code editing and file creation" description="Allow write_file, patch_file, and delete_file. Every mutation still requires approval." toggle={{ checked: p.fileTools, onChange: (value) => props.onPreference({ fileTools: value }) }} /><NativeRow icon={<Cloud size={22} />} title="Allow network egress" description="Enables configured web tools and remote MCP calls. Provider requests are separate and always required for chat." toggle={{ checked: p.networkEgress, onChange: (value) => props.onPreference({ networkEgress: value }) }} /></NativeCard>
    {!p.networkEgress && <div className="native-warning"><Network size={18} /><span>Web and MCP tools are currently removed from the model registry.</span></div>}
    <NativeSectionLabel>Tool access</NativeSectionLabel><NativeCard className="native-radio-list">{([
      ["auto", "Auto", "Core workspace tools plus enabled web and connector tools"],
      ["on_demand", "On demand", "Core files and connected MCP tools; omit optional web research tools"],
      ["always", "Always available", "Include every enabled capability in each model call"],
    ] as const).map(([value, title, description]) => <button key={value} className={p.toolAccess === value ? "selected" : ""} onClick={() => props.onPreference({ toolAccess: value })}><span><strong>{title}</strong><small>{description}</small></span>{p.toolAccess === value && <Check size={20} />}</button>)}</NativeCard>
    <NativeSectionLabel>Provider resilience</NativeSectionLabel><NativeCard><NativeRow icon={<BellRing size={22} />} title="Retry transient provider failures" description="Retry rate limits and 5xx responses once with backoff. Authentication and validation failures are not retried." toggle={{ checked: p.providerRetry, onChange: (value) => props.onPreference({ providerRetry: value }) }} /></NativeCard>
    <div className="native-footnote"><Wrench size={17} /><p>No terminal, package installer, Git client, emulator, or compiler is exposed. Static checks report exactly what they inspect.</p></div>
  </div></>;
}

const voicePresets = [
  { id: "rounded", name: "Rounded", pitch: 1, rate: 1, description: "Balanced and conversational" },
  { id: "buttery", name: "Buttery", pitch: 0.9, rate: 0.9, description: "Slower and warm" },
  { id: "airy", name: "Airy", pitch: 1.15, rate: 1.05, description: "Light and brisk" },
  { id: "classy", name: "Classy", pitch: 0.82, rate: 0.92, description: "Low and measured" },
  { id: "grounded", name: "Grounded", pitch: 0.95, rate: 0.82, description: "Deliberate and calm" },
] as const;

export function VoiceScreen(props: ScreenProps) {
  const p = props.data.preferences;
  const [speaking, setSpeaking] = useState(false);
  const preview = async () => {
    if (speaking) { await stopDeviceSpeech(); setSpeaking(false); return; }
    if (!isDeviceSpeechAvailable()) { props.notify("Speech synthesis is unavailable in this browser or WebView.", true); return; }
    const preset = voicePresets.find((item) => item.id === p.voicePreset) ?? voicePresets[0];
    setSpeaking(true);
    try {
      await speakDeviceText({
        text: "Your harness is ready. Every change still waits for your approval.",
        language: p.voiceLanguage,
        pitch: preset.pitch,
        rate: preset.rate * p.speechRate,
      });
    } catch (error) {
      props.notify(error instanceof Error ? error.message : "Speech synthesis failed.", true);
    } finally {
      setSpeaking(false);
    }
  };
  useEffect(() => () => { void stopDeviceSpeech(); }, []);
  return <><ScreenHeader title="Voice and dictation" onBack={props.onBack} /><div className="native-screen-scroll">
    <NativeSectionLabel>Voice mode</NativeSectionLabel><div className="voice-preset-rail">{voicePresets.map((preset) => <button key={preset.id} className={p.voicePreset === preset.id ? "selected" : ""} onClick={() => props.onPreference({ voicePreset: preset.id })}><span>{preset.name}</span><small>{preset.description}</small></button>)}</div><div className="voice-dots">{voicePresets.map((preset) => <i key={preset.id} className={p.voicePreset === preset.id ? "active" : ""} />)}</div>
    <button className="native-black-button" onClick={preview}>{speaking ? <LoaderCircle className="spin" size={18} /> : <AudioLines size={18} />} Preview installed device voice</button>
    <p className="native-inline-note">Presets tune your device’s installed speech synthesizer; they do not download or imitate a cloud voice.</p>
    <NativeCard><label className="native-select-row"><span>Voice language <em>Beta</em></span><select value={p.voiceLanguage} onChange={(event) => props.onPreference({ voiceLanguage: event.target.value })}><option value="en-US">English (US)</option><option value="en-GB">English (UK)</option><option value="es-ES">Español</option><option value="fr-FR">Français</option><option value="de-DE">Deutsch</option><option value="hi-IN">हिन्दी</option><option value="ja-JP">日本語</option></select></label><label className="native-select-row"><span>Speed</span><select value={p.speechRate} onChange={(event) => props.onPreference({ speechRate: Number(event.target.value) })}><option value={0.75}>Relaxed</option><option value={1}>Normal</option><option value={1.25}>Fast</option><option value={1.5}>Very fast</option></select></label></NativeCard>
    <NativeCard><NativeRow title="Approve by voice" description="While a diff is pending, say “approve” or “reject”. Uses supported on-device/browser speech recognition and shows the transcript before continuing." toggle={{ checked: p.voiceApproval, onChange: (value) => props.onPreference({ voiceApproval: value }) }} /><NativeRow title="Allow while this phone is locked" description="Unavailable: a WebView cannot safely accept or execute approvals while Android is locked. Unlock the app to use voice approval." toggle={{ checked: false, disabled: true, onChange: () => undefined }} /></NativeCard>
    <NativeSectionLabel>Dictation</NativeSectionLabel><NativeCard><label className="native-select-row"><span>Language</span><select value={p.dictationLanguage} onChange={(event) => props.onPreference({ dictationLanguage: event.target.value })}><option value="auto">Auto</option><option value="en-US">English (US)</option><option value="en-GB">English (UK)</option><option value="es-ES">Español</option><option value="fr-FR">Français</option><option value="de-DE">Deutsch</option><option value="hi-IN">हिन्दी</option></select></label><NativeRow title="Show live transcript" description="See interim words as you speak in dictation and voice approval." toggle={{ checked: p.liveTranscript, onChange: (value) => props.onPreference({ liveTranscript: value }) }} /></NativeCard>
    <NativeCard><NativeRow icon={<ShieldCheck size={21} />} title="Privacy settings" onClick={() => props.onNavigate("privacy")} /></NativeCard>
  </div></>;
}

export function AutomationScreen(props: ScreenProps) {
  const [schedules, setSchedules] = useState<AutomationScheduleDTO[]>([]);
  const [loading, setLoading] = useState(false);
  const [creating, setCreating] = useState(false);
  const [editing, setEditing] = useState<AutomationScheduleDTO | null>(null);
  const [cronExpression, setCronExpression] = useState("");
  const p = props.data.preferences;

  useEffect(() => {
    void loadSchedules();
  }, []);

  const loadSchedules = async () => {
    setLoading(true);
    try {
      const result = await parseApiResponse<AutomationScheduleDTO[]>(
        await apiFetch("/api/automation-schedules")
      );
      setSchedules(result);
    } catch (error) {
      props.notify(error instanceof Error ? error.message : "Could not load schedules", true);
    } finally {
      setLoading(false);
    }
  };

  const handleCreate = async () => {
    if (!cronExpression.trim()) return;
    setCreating(true);
    try {
      await parseApiResponse(await apiFetch("/api/automation-schedules", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          name: `Schedule ${new Date().toLocaleString()}`,
          cronExpression: cronExpression.trim(),
          isActive: false,
        }),
      }));
      await loadSchedules();
      setCronExpression("");
      props.notify("Schedule created");
    } catch (error) {
      props.notify(error instanceof Error ? error.message : "Could not create schedule", true);
    } finally {
      setCreating(false);
    }
  };

  const handleEdit = async (schedule: AutomationScheduleDTO) => {
    setEditing(schedule);
  };

  const handleSaveEdit = async () => {
    if (!editing || !cronExpression.trim()) return;
    setCreating(true);
    try {
      await parseApiResponse(await apiFetch(`/api/automation-schedules/${editing.id}`, {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          name: editing.name,
          cronExpression: cronExpression.trim(),
        }),
      }));
      await loadSchedules();
      setEditing(null);
      setCronExpression("");
      props.notify("Schedule updated");
    } catch (error) {
      props.notify(error instanceof Error ? error.message : "Could not update schedule", true);
    } finally {
      setCreating(false);
    }
  };

  const handleDelete = async (id: string) => {
    if (!window.confirm("Delete this schedule?")) return;
    setCreating(true);
    try {
      await parseApiResponse(await apiFetch(`/api/automation-schedules/${id}`, {
        method: "DELETE",
      }));
      await loadSchedules();
      props.notify("Schedule deleted");
    } catch (error) {
      props.notify(error instanceof Error ? error.message : "Could not delete schedule", true);
    } finally {
      setCreating(false);
    }
  };

  return <><ScreenHeader title="Automation" onBack={props.onBack} close /><div className="native-screen-scroll">
    <NativeSectionLabel>Cron Schedules</NativeSectionLabel>
    {loading ? (
      <NativeCard>Loading schedules...</NativeCard>
    ) : schedules.length === 0 ? (
      <NativeEmpty icon={<LoaderCircle size={28} />} title="No schedules" description="Create a new cron-based schedule for reminders, backups, or automation." />
    ) : (
      <NativeCard className="native-link-list">
        {schedules.map((schedule) => (
          <NativeCard key={schedule.id} className="native-link-list">
            <NativeRow icon={<LoaderCircle size={21} />} title={schedule.name} description={schedule.description} />
            <NativeRow title="Cron" description={schedule.cronExpression} />
            <NativeRow title="Status" description={schedule.isActive ? "Active" : "Inactive"} />
            <NativeRow title="Linked" description={schedule.projectId ? `Project: ${schedule.projectId}` : schedule.connectorId ? `Connector: ${schedule.connectorId}` : "None"} />
          </NativeCard>
        ))}
      </NativeCard>
    )}
    <NativeCard className="native-link-list">
      <button onClick={() => setCreating(true)}><Plus size={21} /> Create new schedule</button>
      {creating ? <LoaderCircle size={14} /> : ""}
    </NativeCard>
    {editing && (
      <NativeSheet open={true} title="Edit Schedule" onClose={() => { setEditing(null); setCronExpression(""); }}>
        <textarea className="native-sheet-textarea" rows={4} value={cronExpression || editing.cronExpression} onChange={(event) => setCronExpression(event.target.value)} maxLength={100} placeholder="* * * * *" aria-label="Cron expression" />
        <div className="native-sheet-actions">
          <button className="native-black-button" onClick={handleSaveEdit}>Save</button>
          <button className="native-black-button" onClick={() => { setEditing(null); setCronExpression(""); }}>Cancel</button>
        </div>
      </NativeSheet>
    )}
  </div></>;
}

export function PersonalizeScreen(props: ScreenProps) {
  const p = props.data.preferences;
  const [instructions, setInstructions] = useState(p.globalInstructions);
  const [saving, setSaving] = useState(false);
  const save = async () => { setSaving(true); const ok = await props.onPreference({ globalInstructions: instructions }); setSaving(false); if (ok) props.notify("Global instructions saved"); };
  return <><ScreenHeader title="Your Claude" onBack={props.onBack} /><div className="native-screen-scroll">
    <NativeSectionLabel>Instructions</NativeSectionLabel><NativeCard className="native-instructions-card"><textarea value={instructions} onChange={(event) => setInstructions(event.target.value)} maxLength={12000} rows={7} placeholder="Example: Prefer small patches, Kotlin for Android code, and concise explanations." aria-label="Global instructions" /><div><span>{instructions.length.toLocaleString()} / 12,000</span><button disabled={saving || instructions === p.globalInstructions} onClick={save}>{saving ? <LoaderCircle className="spin" size={15} /> : <Check size={15} />} Save instructions</button></div></NativeCard><p className="native-inline-note">Instructions are appended to the system context of every new model call. Repository instructions still apply.</p>
    <NativeSectionLabel>Memory</NativeSectionLabel><NativeCard><NativeRow title="Use saved memory" description="Include only the visible, user-approved memories below in provider calls." toggle={{ checked: p.memoryEnabled, onChange: (value) => props.onPreference({ memoryEnabled: value }) }} /><NativeRow title="Include sensitive topics in generated memory" description="Permit relevant sensitive topics only when explicitly generating memory. Off by default." toggle={{ checked: p.sensitiveMemory, onChange: (value) => props.onPreference({ sensitiveMemory: value }) }} /><NativeRow title="Claude’s memory" description={`${props.data.memories.length} saved entr${props.data.memories.length === 1 ? "y" : "ies"}. View, add, edit, generate, or delete.`} onClick={() => props.onNavigate("memory")} /></NativeCard>
    <NativeSectionLabel>Conversation context</NativeSectionLabel><NativeCard><NativeRow title="Carry completed runs into follow-ups" description="When off, each prompt starts a fresh provider conversation while the visible journal remains stored." toggle={{ checked: p.shareContextHistory, onChange: (value) => props.onPreference({ shareContextHistory: value }) }} /></NativeCard>
  </div></>;
}

export function MemoryScreen(props: ScreenProps) {
  const [adding, setAdding] = useState(false);
  const [draft, setDraft] = useState("");
  const [editing, setEditing] = useState<MemoryDTO | null>(null);
  const [busy, setBusy] = useState(false);
  const updateList = async () => { const result = await parseApiResponse<BootstrapDTO>(await apiFetch("/api/bootstrap")); props.onWorkspace(result); };
  const save = async () => {
    if (!draft.trim()) return; setBusy(true);
    try {
      await parseApiResponse(await apiFetch("/api/memories", { method: editing ? "PATCH" : "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ id: editing?.id, content: draft }) }));
      await updateList(); setAdding(false); setEditing(null); setDraft(""); props.notify(editing ? "Memory updated" : "Memory saved");
    } catch (error) { props.notify(error instanceof Error ? error.message : "Could not save memory", true); }
    finally { setBusy(false); }
  };
  const remove = async (memory: MemoryDTO) => {
    if (!window.confirm("Delete this saved memory?")) return; setBusy(true);
    try { await parseApiResponse(await apiFetch(`/api/memories?id=${memory.id}`, { method: "DELETE" })); await updateList(); props.notify("Memory deleted"); }
    catch (error) { props.notify(error instanceof Error ? error.message : "Delete failed", true); }
    finally { setBusy(false); }
  };
  const generate = async () => {
    const session = props.data.activeSession; if (!session) return; setBusy(true);
    try {
      const result = await parseApiResponse<{ saved: number }>(await apiFetch("/api/memories/generate", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ sessionId: session.id }) }));
      await updateList(); props.notify(result.saved ? `${result.saved} durable memories generated and saved` : "The model found no durable facts to save");
    } catch (error) { props.notify(error instanceof Error ? error.message : "Memory generation failed", true); }
    finally { setBusy(false); }
  };
  return <><ScreenHeader title="Claude’s memory" onBack={props.onBack} action={<button className="native-circle-button" onClick={() => { setDraft(""); setEditing(null); setAdding(true); }} aria-label="Add memory"><Plus size={22} /></button>} /><div className="native-screen-scroll">
    <NativeCard className="native-info-card"><Brain size={25} /><h3>Visible and editable by design</h3><p>Only these entries join your model context. Generation makes a separate provider request and never runs silently.</p><button onClick={generate} disabled={busy || !props.data.activeSession?.messages?.length}>{busy ? <LoaderCircle className="spin" size={16} /> : <Sparkles size={16} />} Generate from current session</button></NativeCard>
    <div className="memory-list">{props.data.memories.map((memory) => <NativeCard key={memory.id} className="memory-item"><p>{memory.content}</p><footer><span>{memory.source === "manual" ? "Added manually" : "Generated from session"} · {new Date(memory.createdAt).toLocaleDateString()}</span><div><button onClick={() => { setEditing(memory); setDraft(memory.content); setAdding(true); }}>Edit</button><button onClick={() => remove(memory)} aria-label={`Delete memory: ${memory.content.slice(0, 80)}`}><Trash2 size={16} /></button></div></footer></NativeCard>)}{!props.data.memories.length && <NativeEmpty icon={<MemoryStick size={28} />} title="No memories yet" description="Add a durable preference or generate candidates from the current real transcript." />}</div>
    <NativeSheet open={adding} title={editing ? "Edit memory" : "Add memory"} onClose={() => { setAdding(false); setEditing(null); }}><textarea className="native-sheet-textarea" rows={5} value={draft} onChange={(event) => setDraft(event.target.value)} maxLength={1200} placeholder="A durable preference or project fact…" aria-label={editing ? "Edit memory" : "New memory"} /><button className="native-black-button" onClick={save} disabled={busy || !draft.trim()}>{busy ? <LoaderCircle className="spin" size={17} /> : <Check size={17} />} Save memory</button></NativeSheet>
  </div></>;
}

export function PrivacyScreen(props: ScreenProps) {
  const p = props.data.preferences;
  const [confirming, setConfirming] = useState(false);
  const [phrase, setPhrase] = useState("");
  const [busy, setBusy] = useState(false);
  const hasActiveRun = hasActiveRunInWorkspace(props.data);
  const clear = async () => {
    setBusy(true);
    try { const result = await parseApiResponse<{ workspace: BootstrapDTO }>(await apiFetch("/api/sessions/clear", { method: "DELETE" })); props.onWorkspace(result.workspace); setConfirming(false); setPhrase(""); props.notify("Stored sessions and run journals deleted"); }
    catch (error) { props.notify(error instanceof Error ? error.message : "Could not delete sessions", true); }
    finally { setBusy(false); }
  };
  const location = async (enabled: boolean) => {
    const deviceRegion = enabled ? `${Intl.DateTimeFormat().resolvedOptions().locale} · ${Intl.DateTimeFormat().resolvedOptions().timeZone}` : "";
    await props.onPreference({ locationMetadata: enabled, deviceRegion });
  };
  return <><ScreenHeader title="Privacy" onBack={props.onBack} /><div className="native-screen-scroll">
    <NativeCard className="native-info-card"><ShieldCheck size={25} /><h3>Data privacy</h3><p>Pocket Harness is an unofficial client, not an Anthropic service. It does not train models. Your configured provider receives prompts, enabled context, tool results, and attachments under its own privacy policy.</p><a href="https://www.anthropic.com/privacy" target="_blank" rel="noreferrer">Anthropic privacy policy <ArrowUpRight size={15} /></a></NativeCard>
    <NativeCard><NativeRow title="Region metadata" description={p.locationMetadata ? `Enabled: ${p.deviceRegion}. Uses browser locale and timezone only—never GPS or precise coordinates.` : "Share coarse browser locale and timezone with the model. No GPS permission or precise coordinates."} toggle={{ checked: p.locationMetadata, onChange: location }} /><NativeRow title="Carry chat and coding history into follow-ups" description="Controls provider context reuse, not local journal storage." toggle={{ checked: p.shareContextHistory, onChange: (value) => props.onPreference({ shareContextHistory: value }) }} /><NativeRow title="Use saved memory" description="Include visible memories in provider requests. Disable to withhold them without deleting." toggle={{ checked: p.memoryEnabled, onChange: (value) => props.onPreference({ memoryEnabled: value }) }} /></NativeCard>
    <div className="native-footnote"><Mic2 size={17} /><p>Dictation uses the speech service exposed by your browser or Android WebView. Pocket Harness does not upload audio to its database or use recordings for training.</p></div>
    <NativeCard><NativeRow title="Sharing and exports" description="Export or use the native share sheet on demand" onClick={() => props.onNavigate("sharing")} /></NativeCard>
    <NativeSectionLabel>Stored sessions</NativeSectionLabel><NativeCard><NativeRow danger title="Delete all stored sessions" description={`Permanently delete ${props.data.sessions.length} sessions, messages, runs, and approval history. Projects and providers remain.`} onClick={() => setConfirming(true)} /></NativeCard>
    {deviceBackupAvailable() && <><NativeSectionLabel>Device backup</NativeSectionLabel><DeviceBackupCard notify={props.notify} hasActiveRun={hasActiveRun} /></>}
    <NativeSheet open={confirming} title="Delete every session?" onClose={() => setConfirming(false)}><p className="native-sheet-copy">This cannot be undone. Type <strong>DELETE</strong> to confirm. Active runs must be resolved first.</p><input className="native-text-input" value={phrase} onChange={(event) => setPhrase(event.target.value)} placeholder="DELETE" autoCapitalize="characters" aria-label="Type DELETE to confirm" /><button className="native-danger-solid" disabled={phrase !== "DELETE" || busy} onClick={clear}>{busy ? <LoaderCircle className="spin" size={17} /> : <Trash2 size={17} />} Delete sessions permanently</button></NativeSheet>
  </div></>;
}

export function SharingScreen(props: ScreenProps) {
  const session = props.data.activeSession;
  const [busy, setBusy] = useState(false);
  const share = async (format: "json" | "markdown") => {
    if (!session) return; setBusy(true);
    try {
      const response = await apiFetch(`/api/export?sessionId=${session.id}&format=${format}`);
      const expectedType = format === "json" ? "application/json" : "text/markdown";
      const contentType = (response.headers.get("content-type") ?? "").toLowerCase();
      if (!response.ok || !contentType.startsWith(expectedType)) {
        const failure = await readJsonBody<{ error?: string }>(response).catch(() => null);
        throw new Error(failure?.error ?? "Export failed: the server did not return the expected file. Check the server URL.");
      }
      const blob = await response.blob();
      const file = new File([blob], `${session.title.replace(/[^a-z0-9]+/gi, "-")}.${format === "json" ? "json" : "md"}`, { type: blob.type });
      if (navigator.share && navigator.canShare?.({ files: [file] })) await navigator.share({ title: session.title, text: "Pocket Harness session export", files: [file] });
      else { const url = URL.createObjectURL(blob); const anchor = document.createElement("a"); anchor.href = url; anchor.download = file.name; anchor.click(); setTimeout(() => URL.revokeObjectURL(url), 1000); }
    } catch (error) { if ((error as Error).name !== "AbortError") props.notify(error instanceof Error ? error.message : "Sharing failed", true); }
    finally { setBusy(false); }
  };
  const copy = async () => {
    if (!session) return;
    const text = `${session.title}\n${session.model}\n${session.messages?.filter((message) => message.role !== "tool").map((message) => `${message.role}: ${message.content}`).join("\n\n") ?? ""}`;
    try {
      if (navigator.clipboard) await navigator.clipboard.writeText(text);
      else {
        const area = document.createElement("textarea"); area.value = text; area.style.position = "fixed"; area.style.opacity = "0";
        document.body.appendChild(area); area.select(); document.execCommand("copy"); area.remove();
      }
      props.notify("Transcript copied to clipboard");
    } catch { props.notify("Clipboard access was denied. Use a file export instead.", true); }
  };
  return <><ScreenHeader title="Sharing" onBack={props.onBack} /><div className="native-screen-scroll"><NativeCard className="native-info-card"><Share2 size={25} /><h3>{session?.title ?? "No active session"}</h3><p>Exports contain the real conversation, tool inputs and outputs, run history, and project files. Review for secrets before sharing.</p></NativeCard><NativeCard><NativeRow icon={<ArrowDownToLine size={21} />} title="Share Markdown transcript" description="Readable conversation and run summary" onClick={() => share("markdown")} /><NativeRow icon={<Database size={21} />} title="Share complete JSON" description="Transcript, tools, runs, and project files" onClick={() => share("json")} /><NativeRow icon={<Copy size={21} />} title="Copy transcript text" description="User and assistant messages only" onClick={copy} /></NativeCard>{busy && <div className="native-loading-line"><LoaderCircle className="spin" size={17} /> Preparing actual export…</div>}<NativeCard><NativeRow title="Include completed context in future runs" description="This privacy control is shared with Your Claude." toggle={{ checked: props.data.preferences.shareContextHistory, onChange: (value) => props.onPreference({ shareContextHistory: value }) }} /></NativeCard></div></>;
}

const LICENSES = [
  ["Next.js", "Vercel", "MIT", "https://github.com/vercel/next.js/blob/canary/license.md"],
  ["React", "Meta Platforms", "MIT", "https://github.com/facebook/react/blob/main/LICENSE"],
  ["Drizzle ORM", "Drizzle Team", "Apache-2.0", "https://github.com/drizzle-team/drizzle-orm/blob/main/LICENSE"],
  ["PostgreSQL node driver", "Brian Carlson", "MIT", "https://github.com/brianc/node-postgres/blob/master/LICENSE"],
  ["Capacitor Core", "Ionic", "MIT", "https://github.com/ionic-team/capacitor/blob/main/LICENSE"],
  ["Capacitor Android", "Ionic", "MIT", "https://github.com/ionic-team/capacitor/blob/main/LICENSE"],
  ["Capacitor App", "Ionic", "MIT", "https://github.com/ionic-team/capacitor-plugins/blob/main/app/LICENSE"],
  ["Capacitor Haptics", "Ionic", "MIT", "https://github.com/ionic-team/capacitor-plugins/blob/main/haptics/LICENSE"],
  ["Capacitor Preferences", "Ionic", "MIT", "https://github.com/ionic-team/capacitor-plugins/blob/main/preferences/LICENSE"],
  ["Capacitor Status Bar", "Ionic", "MIT", "https://github.com/ionic-team/capacitor-plugins/blob/main/status-bar/LICENSE"],
  ["Lucide", "Lucide Contributors", "ISC", "https://github.com/lucide-icons/lucide/blob/main/LICENSE"],
  ["Tailwind CSS", "Tailwind Labs", "MIT", "https://github.com/tailwindlabs/tailwindcss/blob/main/LICENSE"],
  ["React Markdown", "Espen Hovlandsdal", "MIT", "https://github.com/remarkjs/react-markdown/blob/main/license"],
  ["Remark GFM", "Titus Wormer", "MIT", "https://github.com/remarkjs/remark-gfm/blob/main/license"],
  ["AndroidX Activity", "The Android Open Source Project", "Apache-2.0", "https://developer.android.com/jetpack/androidx/releases/activity"],
  ["Kotlin standard library", "JetBrains", "Apache-2.0", "https://github.com/JetBrains/kotlin/blob/master/license/LICENSE.txt"],
] as const;

export function LicensesScreen({ onBack }: Pick<ScreenProps, "onBack">) {
  const [query, setQuery] = useState("");
  const filtered = LICENSES.filter((item) => item.join(" ").toLowerCase().includes(query.toLowerCase()));
  return <><ScreenHeader title="Licenses" onBack={onBack} /><div className="native-screen-scroll"><div className="native-search"><Search size={20} /><input value={query} onChange={(event) => setQuery(event.target.value)} placeholder="Search open-source licenses" aria-label="Search open-source licenses" /></div><NativeCard className="license-list">{filtered.map(([name, author, license, url]) => <a key={name} href={url} target="_blank" rel="noreferrer"><strong>{name}</strong><span>{author}</span><small>{license}</small><ArrowUpRight size={15} /></a>)}{!filtered.length && <NativeEmpty icon={<BookOpen size={25} />} title="No matching package" description="Clear the search to see every attribution." />}</NativeCard><p className="native-inline-note">Selecting an entry opens the upstream license or project documentation. Package names and licenses are provided for attribution, not legal advice.</p></div></>;
}

export function AboutScreen({ onBack }: Pick<ScreenProps, "onBack">) {
  return <><ScreenHeader title="About and boundaries" onBack={onBack} /><div className="native-screen-scroll"><NativeCard className="native-info-card"><Code2 size={26} /><h3>Pocket Harness 1.0</h3><p>An unofficial, provider-agnostic Android coding client. It is not distributed or endorsed by Anthropic.</p></NativeCard><NativeSectionLabel>What executes here</NativeSectionLabel><NativeCard><NativeRow title="Virtual project files" description="Real PostgreSQL records with exact patches, revision-safe editor saves, and diffs" /><NativeRow title="Static checks" description="JSON parsing, merge markers, whitespace, long lines, and final newlines" /><NativeRow title="Provider and MCP calls" description="Actual server-side HTTP requests with persisted responses and errors" /></NativeCard><NativeSectionLabel>What requires external tooling</NativeSectionLabel><NativeCard><NativeRow title="Shell, Git, packages, and compilation" description="Not exposed by this harness" /><NativeRow title="Android builds and emulator tests" description="Run the included Gradle project in Android Studio or CI" /><NativeRow title="Third-party OAuth" description="Use a trusted MCP bridge or the provider’s official integration flow" /></NativeCard><NativeCard className="native-info-card"><Smartphone size={23} /><h3>Build the native shell</h3><pre>NEXT_PUBLIC_API_BASE_URL=https://your-host{`\n`}npm run build:static{`\n`}npx cap sync android</pre><a href="/ANDROID.md" target="_blank">Open complete Android instructions <ArrowUpRight size={15} /></a></NativeCard></div></>;
}
