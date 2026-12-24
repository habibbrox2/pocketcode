"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import type { ChangeEvent } from "react";
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";
import {
  ArrowUp,
  AudioLines,
  Bot,
  Camera,
  Check,
  CheckCheck,
  ChevronDown,
  CircleAlert,
  CircleDashed,
  FileCode2,
  FileUp,
  Files,
  Globe2,
  ImagePlus,
  KeyRound,
  LoaderCircle,
  Mic2,
  Network,
  Paperclip,
  Play,
  Plus,
  RotateCcw,
  Search,
  ShieldCheck,
  Square,
  User,
  Video,
  Wrench,
  X,
} from "lucide-react";
import type { AttachmentDTO, MessageDTO, ProjectDTO, ProviderDTO, SessionDTO, ToolActionDTO } from "@/lib/types";
import type { AppPreferences } from "@/lib/app-preferences";
import type { MobileScreen } from "./screen-ui";
import { useSpeechRecognition } from "@/lib/use-speech-recognition";
import { isDeviceSpeechAvailable, speakDeviceText, stopDeviceSpeech } from "@/lib/device-speech";
import { VideoRecorder } from "./video-recorder";

const suggestions = [
  { label: "Audit approval flow", prompt: "Audit src/domain/approval.ts and the tool registry. Explain any state-transition risks, then propose a focused fix if one is needed." },
  { label: "Harden provider URLs", prompt: "Inspect src/providers/messages.ts. Check endpoint normalization and credential handling, make a narrowly scoped improvement, and run the available checks." },
  { label: "Review Android manifest", prompt: "Review the Android manifest and MainActivity for security and lifecycle concerns. Ground your findings in the actual files; do not claim to run an emulator." },
];

function ToolIcon({ name }: { name: string }) {
  if (name.includes("search")) return <Search size={15} />;
  if (name.includes("file")) return <FileCode2 size={15} />;
  return <Wrench size={15} />;
}

function InlineChart({ source }: { source: string }) {
  let spec: { title?: string; type?: string; data?: Array<{ label?: string; value?: number }> } | null = null;
  let parseFailed = false;
  try {
    spec = JSON.parse(source) as { title?: string; type?: string; data?: Array<{ label?: string; value?: number }> };
  } catch {
    parseFailed = true;
  }
  if (parseFailed) return <pre className="chart-error">Invalid chart JSON. The source remains available in run history.</pre>;
  const data = (spec!.data ?? []).filter((item) => item.label && Number.isFinite(item.value)).slice(0, 12);
  if (!data.length) return <pre className="chart-error">Chart spec needs data with label and numeric value fields.</pre>;
  const maximum = Math.max(...data.map((item) => Math.abs(Number(item.value))), 1);
  return <figure className="inline-chart"><figcaption>{spec!.title ?? "Model-supplied chart"}</figcaption><div className={spec!.type === "bar-horizontal" ? "horizontal" : "vertical"}>{data.map((item, index) => <div className="chart-item" key={`${item.label}-${index}`}><span>{item.label}</span><div className="chart-track"><i style={{ width: `${Math.max(2, Math.abs(Number(item.value)) / maximum * 100)}%` }} /></div><strong>{Number(item.value).toLocaleString()}</strong></div>)}</div><small>Local visualization of the model’s JSON chart spec. Values are not independently verified.</small></figure>;
}

function RichMarkdown({ content, visualizations }: { content: string; visualizations: boolean }) {
  if (!visualizations || !content.includes("```chart")) return <ReactMarkdown remarkPlugins={[remarkGfm]}>{content}</ReactMarkdown>;
  const parts: Array<{ text?: string; chart?: string }> = [];
  let cursor = 0;
  for (const match of content.matchAll(/```chart\s*([\s\S]*?)```/g)) {
    const index = match.index ?? 0;
    if (index > cursor) parts.push({ text: content.slice(cursor, index) });
    parts.push({ chart: match[1] }); cursor = index + match[0].length;
  }
  if (cursor < content.length) parts.push({ text: content.slice(cursor) });
  return <>{parts.map((part, index) => part.chart !== undefined ? <InlineChart key={index} source={part.chart} /> : <ReactMarkdown key={index} remarkPlugins={[remarkGfm]}>{part.text}</ReactMarkdown>)}</>;
}

function ToolMessage({ message }: { message: MessageDTO }) {
  const name = message.toolName ?? "unknown_tool";
  return (
    <details className={`tool-message status-${message.status}`}>
      <summary>
        <span className="tool-icon"><ToolIcon name={name} /></span>
        <div><strong>{name}</strong><span>{message.status.replaceAll("_", " ")}</span></div>
        {message.status === "running" ? <LoaderCircle className="spin" size={15} /> : message.status === "failed" || message.status === "rejected" ? <CircleAlert size={15} /> : message.status === "awaiting_approval" ? <ShieldCheck size={15} /> : <Check size={15} />}
        <ChevronDown className="details-chevron" size={14} />
      </summary>
      <div className="tool-detail">
        <span>INPUT</span><pre>{JSON.stringify(message.toolInput ?? {}, null, 2)}</pre>
        <span>OUTPUT</span><pre>{message.toolOutput ?? "Waiting for tool output…"}</pre>
      </div>
    </details>
  );
}

function Diff({ value }: { value: string }) {
  return <pre className="diff-view">{value.split("\n").map((line, index) => <span key={index} className={line.startsWith("+") ? "diff-add" : line.startsWith("-") ? "diff-remove" : line.startsWith("@@") ? "diff-hunk" : ""}>{line || " "}</span>)}</pre>;
}

function ApprovalDock({
  actions,
  busy,
  onResolve,
  preferences,
  notify,
}: {
  actions: ToolActionDTO[];
  busy: boolean;
  onResolve: (runId: string, decisions: Record<string, "approved" | "rejected">) => void;
  preferences: AppPreferences;
  notify: (message: string, error?: boolean) => void;
}) {
  const [decisions, setDecisions] = useState<Record<string, "approved" | "rejected">>({});
  const [heard, setHeard] = useState("");
  const handled = useRef(false);
  const speech = useSpeechRecognition();
  const signature = actions.map((action) => action.id).join("|");
  const runId = actions[0]?.runId;
  useEffect(() => { setDecisions({}); handled.current = false; setHeard(""); }, [signature]);
  useEffect(() => {
    if (!preferences.voiceApproval || !actions.length || busy || handled.current || speech.listening) return;
    speech.start({
      language: preferences.voiceLanguage,
      continuous: true,
      onError: notify,
      onTranscript: (text, final) => {
        if (preferences.liveTranscript) setHeard(text);
        if (!final || handled.current) return;
        const command = text.toLowerCase().match(/\b(approve|approved|yes|confirm|reject|rejected|no|deny)\b/g)?.at(-1);
        if (!command || !runId) return;
        const decision = ["approve", "approved", "yes", "confirm"].includes(command) ? "approved" as const : "rejected" as const;
        handled.current = true;
        const next = Object.fromEntries(actions.map((action) => [action.id, decision]));
        setDecisions(next); speech.stop();
        notify(`Voice command heard: ${decision === "approved" ? "approve" : "reject"}. Continuing the run.`);
        onResolve(runId, next);
      },
    });
  }, [preferences.voiceApproval, preferences.voiceLanguage, preferences.liveTranscript, signature, busy]);
  if (!actions.length) return null;
  const complete = actions.every((action) => decisions[action.id]);
  const setAll = (decision: "approved" | "rejected") => setDecisions(Object.fromEntries(actions.map((action) => [action.id, decision])));
  return (
    <section className="approval-dock">
      <header><div><ShieldCheck size={18} /><span><strong>Human approval required</strong><small>{actions.length} mutation{actions.length === 1 ? "" : "s"} paused the exact model run</small></span></div><div className="approval-bulk"><button onClick={() => setAll("approved")}><CheckCheck size={14} /> Approve all</button><button onClick={() => setAll("rejected")}><X size={14} /> Reject all</button></div></header>
      {preferences.voiceApproval && <div className="voice-approval-status"><Mic2 size={13} /><span>{speech.listening ? "Listening for “approve” or “reject”…" : "Voice approval is enabled"}</span>{heard && preferences.liveTranscript && <q>{heard}</q>}</div>}
      <div className="approval-list">
        {actions.map((action) => <article key={action.id} className={`approval-item decision-${decisions[action.id] ?? "none"}`}>
          <div className="approval-file"><div><ToolIcon name={action.toolName} /><span><strong>{action.toolName}</strong><small>{action.path}</small></span></div><div className="decision-buttons"><button className={decisions[action.id] === "approved" ? "approve active" : "approve"} onClick={() => setDecisions((current) => ({ ...current, [action.id]: "approved" }))}><Check size={14} /> Approve</button><button className={decisions[action.id] === "rejected" ? "reject active" : "reject"} onClick={() => setDecisions((current) => ({ ...current, [action.id]: "rejected" }))}><X size={14} /> Reject</button></div></div>
          <Diff value={action.diff} />
        </article>)}
      </div>
      <footer><p>Approved changes are applied to the current file state. Rejections are returned to the model as tool errors.</p><button className="button button-primary small" disabled={!complete || busy} onClick={() => onResolve(runId, decisions)}>{busy ? <LoaderCircle className="spin" size={16} /> : <Play size={15} />} Continue run</button></footer>
    </section>
  );
}

export function ChatView({
  session,
  provider,
  busy,
  onSend,
  onResolve,
  onOpenProvider,
  providers,
  onSelectProvider,
  project,
  preferences,
  notify,
  onOpenScreen,
  onPreference,
}: {
  session: SessionDTO;
  provider?: ProviderDTO;
  busy: boolean;
  onSend: (prompt: string, attachments: AttachmentDTO[]) => void;
  onResolve: (runId: string, decisions: Record<string, "approved" | "rejected">) => void;
  onOpenProvider: () => void;
  providers?: ProviderDTO[];
  onSelectProvider?: (id: string) => void | Promise<void>;
  project: ProjectDTO;
  preferences: AppPreferences;
  notify: (message: string, error?: boolean) => void;
  onOpenScreen: (screen: MobileScreen) => void;
  onPreference: (values: Partial<AppPreferences>) => Promise<boolean>;
}) {
  const [draft, setDraft] = useState("");
  const [attachments, setAttachments] = useState<AttachmentDTO[]>([]);
  const [attachmentMenu, setAttachmentMenu] = useState(false);
  const [providerMenu, setProviderMenu] = useState(false);
  const [projectPicker, setProjectPicker] = useState(false);
  const [recorderOpen, setRecorderOpen] = useState(false);
  const [speaking, setSpeaking] = useState(false);
  const photoInput = useRef<HTMLInputElement>(null);
  const cameraInput = useRef<HTMLInputElement>(null);
  const textInput = useRef<HTMLInputElement>(null);
  const dictationBase = useRef("");
  const speech = useSpeechRecognition();
  const scrollRef = useRef<HTMLDivElement>(null);
  const messages = useMemo(() => session.messages ?? [], [session.messages]);
  const pending = session.pendingActions ?? [];
  const latestRun = session.runs?.[0];

  useEffect(() => {
    const node = scrollRef.current;
    if (node) node.scrollTo({ top: node.scrollHeight, behavior: busy ? "smooth" : "auto" });
  }, [messages.length, busy, pending.length]);

  const submit = () => {
    const clean = draft.trim();
    if (!clean || busy || !provider || pending.length) return;
    onSend(clean, attachments);
    setDraft(""); setAttachments([]);
  };

  const dictate = () => {
    if (speech.listening) { speech.stop(); return; }
    dictationBase.current = draft;
    speech.start({
      language: preferences.dictationLanguage === "auto" ? preferences.voiceLanguage : preferences.dictationLanguage,
      continuous: true,
      onError: (message) => notify(message, true),
      onTranscript: (text) => setDraft(`${dictationBase.current}${dictationBase.current && text ? " " : ""}${text}`),
    });
  };

  const speakLatest = async () => {
    if (speaking) { await stopDeviceSpeech(); setSpeaking(false); return; }
    if (!isDeviceSpeechAvailable()) { notify("Speech synthesis is unavailable on this device.", true); return; }
    const latest = [...messages].reverse().find((message) => message.role === "assistant" && message.content);
    if (!latest) { notify("There is no assistant response to read yet."); return; }
    const text = latest.content.replace(/```[\s\S]*?```/g, " Code block omitted from speech. ").slice(0, 8000);
    const preset = { rounded: [1, 1], buttery: [.9, .9], airy: [1.15, 1.05], classy: [.82, .92], grounded: [.95, .82] }[preferences.voicePreset];
    setSpeaking(true);
    try {
      await speakDeviceText({
        text,
        language: preferences.voiceLanguage,
        pitch: preset[0],
        rate: preset[1] * preferences.speechRate,
      });
    } catch (error) {
      notify(error instanceof Error ? error.message : "Speech synthesis failed.", true);
    } finally {
      setSpeaking(false);
    }
  };

  const imageSelected = async (event: ChangeEvent<HTMLInputElement>) => {
    const files = Array.from(event.target.files ?? []).slice(0, 3 - attachments.length);
    event.target.value = "";
    for (const file of files) {
      if (!file.type.startsWith("image/")) { notify(`${file.name} is not an image.`, true); continue; }
      if (file.size > 12_000_000) { notify(`${file.name} is over the 12 MB capture limit.`, true); continue; }
      try {
        const url = URL.createObjectURL(file);
        const image = await new Promise<HTMLImageElement>((resolve, reject) => { const item = new Image(); item.onload = () => resolve(item); item.onerror = reject; item.src = url; });
        const scale = Math.min(1, 1400 / Math.max(image.naturalWidth, image.naturalHeight));
        const canvas = document.createElement("canvas"); canvas.width = Math.round(image.naturalWidth * scale); canvas.height = Math.round(image.naturalHeight * scale);
        canvas.getContext("2d")?.drawImage(image, 0, 0, canvas.width, canvas.height); URL.revokeObjectURL(url);
        const dataUrl = canvas.toDataURL("image/jpeg", .8);
        const data = dataUrl.split(",")[1];
        if (data.length > 2_700_000) { notify(`${file.name} is still too large after resizing. Crop it and retry.`, true); continue; }
        setAttachments((current) => [...current, { name: file.name.replace(/\.[^.]+$/, ".jpg"), mime: "image/jpeg", data, size: Math.round(data.length * .75) }].slice(0, 3));
      } catch { notify(`Could not decode ${file.name}.`, true); }
    }
    setAttachmentMenu(false);
  };

  const textSelected = async (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0]; event.target.value = ""; if (!file) return;
    if (file.size > 300_000) { notify("Text inserts are limited to 300 KB. Add larger files to the project instead.", true); return; }
    const text = await file.text();
    setDraft((current) => `${current}${current ? "\n\n" : ""}<attachment name="${file.name.replace(/["<>]/g, "")}">\n${text}\n</attachment>\n`);
    setAttachmentMenu(false);
  };

  const insertProjectFile = (path: string) => {
    const file = project.files.find((item) => item.path === path); if (!file) return;
    setDraft((current) => `${current}${current ? "\n\n" : ""}<project-file path="${file.path}">\n${file.content}\n</project-file>\n`);
    setProjectPicker(false); setAttachmentMenu(false);
  };

  return (
    <div className="chat-view">
      <div className="message-scroll" ref={scrollRef}>
        {!messages.length ? <div className="empty-chat">
          <div className="empty-orbit"><Bot size={28} /><span /><span /></div>
          <span className="eyebrow">GROUNDED FROM THE FIRST CALL</span>
          <h2>What should we<br />work through?</h2>
          <p>The agent can inspect and change <strong>claude-android</strong>. Every edit pauses here for your review.</p>
          {!provider ? (
            <button className="connect-empty" onClick={onOpenProvider} aria-label="Connect a model to begin">
              <KeyRound size={18} />
              <span>
                <strong>Connect a model to begin</strong>
                <small>Anthropic or any OpenAI-compatible endpoint</small>
              </span>
              <ArrowUp size={17} />
            </button>
          ) : (
            <div className="suggestion-list">
              {suggestions.map((suggestion, index) => (
                <button
                  key={suggestion.label}
                  onClick={() => setDraft(suggestion.prompt)}
                  aria-label={`Suggestion ${index + 1}: ${suggestion.label}`}
                >
                  <span>0{index + 1}</span>
                  <strong>{suggestion.label}</strong>
                  <ArrowUp size={15} />
                </button>
              ))}
            </div>
          )}
          <div className="empty-boundary">
            <CircleDashed size={14} /> Static checks only. No shell, Git, emulator, or fabricated test output.
          </div>
        </div> : <div className="message-list">
          <div className="conversation-start"><span />SESSION START · {new Date(session.createdAt).toLocaleDateString(undefined, { month: "short", day: "numeric" })}<span /></div>
          {(() => {
  const groups: Array<{ kind: "tool" | "msg"; items: MessageDTO[] }> = [];
  for (const m of messages) {
    if (m.role === "tool") {
      const last = groups[groups.length - 1];
      if (last && last.kind === "tool") last.items.push(m);
      else groups.push({ kind: "tool", items: [m] });
    } else {
      groups.push({ kind: "msg", items: [m] });
    }
  }
  return groups.map((group, gi) => group.kind === "tool" ? (
    <details key={`tool-group-${gi}`} className="tool-timeline" open>
      <summary><Wrench size={14} /> Tool execution timeline · {group.items.length} step{group.items.length === 1 ? "" : "s"}</summary>
      <div className="tool-timeline-items">{group.items.map((m) => <ToolMessage key={m.id} message={m} />)}</div>
    </details>
  ) : (
    <article key={group.items[0].id} className={`chat-message ${group.items[0].role}`}>
      <div className="message-avatar">{group.items[0].role === "user" ? <User size={15} /> : <Bot size={15} />}</div>
      <div className="message-body"><div className="message-meta"><strong>{group.items[0].role === "user" ? "You" : "Claude"}</strong><time>{new Date(group.items[0].createdAt).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}</time></div>{group.items[0].attachments?.length ? <div className="message-attachments">{group.items[0].attachments.map((attachment, index) => <figure key={`${attachment.name}-${index}`}><img src={`data:${attachment.mime};base64,${attachment.data}`} alt={attachment.name} /><figcaption>{attachment.name} · {Math.round(attachment.size / 1024)} KB</figcaption></figure>)}</div> : null}<div className="markdown"><RichMarkdown content={group.items[0].content} visualizations={preferences.inlineVisualizations} /></div></div>
    </article>
  ));
})()}
          {busy && <div className="agent-working"><span className="working-mark"><LoaderCircle className="spin" size={17} /></span><div><strong>Harness is working</strong><p>Waiting on the model or executing a read-only tool. New tool evidence appears as it is committed.</p></div></div>}
          {!busy && latestRun?.status === "failed" && <div className="run-error"><CircleAlert size={18} /><div><strong>Last run stopped</strong><p>{latestRun.error ?? "The provider ended the run unexpectedly."}</p><button className="button button-ghost small" onClick={() => { const lastUser = [...messages].reverse().find((m) => m.role === "user"); if (lastUser) onSend(lastUser.content, []); }}><RotateCcw size={14} /> Retry</button></div></div>}
        </div>}
      </div>
      {pending.length ? <ApprovalDock actions={pending} busy={busy} onResolve={onResolve} preferences={preferences} notify={notify} /> : <div className="composer-wrap">
        <div className={`composer ${busy ? "is-busy" : ""}`}>
          {attachmentMenu && <div className="attachment-menu"><button onClick={() => textInput.current?.click()}><FileUp size={17} /><span>Upload text</span></button><button onClick={() => photoInput.current?.click()}><ImagePlus size={17} /><span>Photos</span></button><button onClick={() => cameraInput.current?.click()}><Camera size={17} /><span>Camera</span></button><button onClick={() => setProjectPicker((value) => !value)}><Files size={17} /><span>Project file</span></button><button onClick={() => { setRecorderOpen(true); setAttachmentMenu(false); }}><Video size={17} /><span>Record video</span></button><button onClick={() => { onOpenScreen("connectors"); setAttachmentMenu(false); }}><Network size={17} /><span>Connectors</span></button><button onClick={() => onPreference({ webSearch: !preferences.webSearch })}><Globe2 size={17} /><span>Web search {preferences.webSearch ? "on" : "off"}</span></button><button onClick={() => onOpenScreen("memory")}><Bot size={17} /><span>Memory</span></button></div>}
          {projectPicker && <div className="attachment-project-picker">{project.files.map((file) => <button key={file.id} onClick={() => insertProjectFile(file.path)}><FileCode2 size={13} />{file.path}<Plus size={12} /></button>)}</div>}
          {attachments.length > 0 && <div className="composer-attachments">{attachments.map((attachment, index) => <figure key={`${attachment.name}-${index}`}><img src={`data:${attachment.mime};base64,${attachment.data}`} alt={attachment.name} /><button onClick={() => setAttachments((current) => current.filter((_, itemIndex) => itemIndex !== index))} aria-label={`Remove ${attachment.name}`}><X size={12} /></button><figcaption>{attachment.name}</figcaption></figure>)}{attachments.length > 1 && <button className="clear-attachments" onClick={() => setAttachments([])} aria-label="Clear all attachments">Clear all</button>}</div>}
          {speech.listening && <div className="dictation-status"><span className="dictation-pulse"><Mic2 size={14} /></span><span>Listening… speak naturally{preferences.liveTranscript ? "; interim words appear above" : ""}</span><button onClick={speech.stop}><Square size={12} /> Stop</button></div>}
          <input ref={photoInput} hidden type="file" accept="image/*" multiple onChange={imageSelected} /><input ref={cameraInput} hidden type="file" accept="image/*" capture="environment" onChange={imageSelected} /><input ref={textInput} hidden type="file" accept=".txt,.md,.json,.js,.jsx,.ts,.tsx,.css,.html,.xml,.kt,.kts,.py,.csv,text/*" onChange={textSelected} />
          <textarea value={draft} onChange={(event) => setDraft(event.target.value)} onKeyDown={(event) => {
            if (event.key === "Enter" && !event.shiftKey) { event.preventDefault(); submit(); }
          }} placeholder={provider ? "Give Claude a grounded coding task…" : "Connect a provider to start…"} aria-label="Task prompt" disabled={!provider || busy} rows={1} maxLength={20000} />
          {providerMenu && <div className="provider-switcher" role="menu" aria-label="Switch provider or model">
            <div className="provider-switcher-head"><span>Switch provider / model</span><button onClick={() => { setProviderMenu(false); onOpenProvider(); }}>Edit current</button></div>
            {providers?.length ? providers.map((item) => <button key={item.id} role="menuitem" className={item.id === session.providerId ? "active" : ""} disabled={busy} onClick={async () => { setProviderMenu(false); await onSelectProvider?.(item.id); }}><span className="provider-mini-dot" /><span><strong>{item.name}</strong><small>{item.model}</small></span>{item.id === session.providerId && <Check size={15} />}</button>) : <p className="provider-switcher-empty">No providers saved yet. Use “Edit current” or Settings to connect one.</p>}
          </div>}
          <div className="composer-bottom"><div className="composer-tools"><button className={attachmentMenu ? "active" : ""} onClick={() => setAttachmentMenu((value) => !value)} aria-label="Add attachment"><Paperclip size={16} /></button><button className={speech.listening ? "active listening" : ""} onClick={dictate} aria-label={speech.listening ? "Stop dictation" : "Dictate task"}><Mic2 size={16} /></button><button className={speaking ? "active" : ""} onClick={speakLatest} aria-label={speaking ? "Stop reading response" : "Read latest response"}><AudioLines size={16} /></button>{(provider?.model || providers?.length) && <button className="button button-ghost small change-model-button" onClick={() => setProviderMenu((value) => !value)} aria-label="Change provider or model" aria-expanded={providerMenu}><Bot size={14} /> Change</button>}</div><span className="composer-provider"><span className="provider-mini-dot" />{provider ? `${provider.name} · ${provider.model}` : "No provider"}</span><span className="composer-hint">SHIFT + ENTER FOR NEWLINE</span>{busy ? <button className="send-button stop-button" onClick={async () => { try { await fetch("/api/agent/stop", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ sessionId: session?.id }) }); notify("Run stopped"); } catch (e) { notify(e instanceof Error ? e.message : "Could not stop", true); } }} aria-label="Stop run"><Square size={18} /></button> : <button className="send-button" onClick={submit} disabled={!draft.trim() || busy || !provider} aria-label="Send task">{busy ? <LoaderCircle className="spin" size={17} /> : <ArrowUp size={18} />}</button>}</div>
        </div>
        <p className="composer-disclaimer">Mutations always require approval. Images are resized locally and sent only to your selected provider.</p>
      </div>}
      <VideoRecorder open={recorderOpen} onClose={() => setRecorderOpen(false)} notify={notify} />
    </div>
  );
}
