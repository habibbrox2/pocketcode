"use client";

import { isValidElement, useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { ChangeEvent, ReactNode } from "react";
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";
import {
  ArrowDown,
  ArrowUp,
  AudioLines,
  Bot,
  Camera,
  Check,
  CheckCheck,
  ChevronDown,
  CircleAlert,
  CircleDashed,
  Cpu,
  Download,
  FileCode2,
  FileUp,
  Files,
  Globe2,
  ImagePlus,
  KeyRound,
  LoaderCircle,
  Mic2,
  Network,
  PhoneCall,
  PhoneOff,
  Paperclip,
  Play,
  Plus,
  RotateCcw,
  Search,
  ShieldCheck,
  Sparkles,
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
import { useJarvisAssistant } from "@/lib/use-jarvis-assistant";
import type { JarvisNavTarget } from "@/lib/jarvis-assistant";
import { isDeviceSpeechAvailable, speakDeviceText, stopDeviceSpeech } from "@/lib/device-speech";
import { apiFetch, parseApiResponse } from "@/lib/api-client";
import { assistantLabel } from "@/lib/assistant-label";
import { CodeBlock } from "./affectui/code-block";
import { MessageActions } from "./affectui/message-actions";
import { SegmentedControl } from "./affectui/segmented-control";
import { ThinkingLoader } from "./affectui/thinking-loader";
import { ToolCallCard, ToolCallGroup } from "./affectui/tool-call-card";
import { AuroraText } from "./magicui/aurora-text";
import { BlurFade } from "./magicui/blur-fade";
import { BorderBeam } from "./magicui/border-beam";
import { GridPattern } from "./magicui/grid-pattern";
import { SparklesText } from "./magicui/sparkles-text";
import { formatThoughtDuration, mapToolCallStatus, toolCallArgSummary, toolCallSummary, toolRetryRunId } from "@/lib/chat-tool-display";
import { VideoRecorder } from "./video-recorder";
import type { ChatSelection } from "@/lib/chat-selection";
import { buildChatSuggestions } from "@/lib/chat-suggestions";
import {
  EMPTY_SUGGESTION_USAGE,
  addClickUsage,
  addPromptUsage,
  loadSuggestionUsage,
  mergeSuggestionUsage,
  saveSuggestionUsage,
  type SuggestionUsage,
} from "@/lib/suggestion-usage";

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

function markdownNodeText(node: ReactNode): string {
  if (typeof node === "string" || typeof node === "number") return String(node);
  if (Array.isArray(node)) return node.map(markdownNodeText).join("");
  if (isValidElement(node)) return markdownNodeText((node.props as { children?: ReactNode }).children);
  return "";
}

/**
 * Fenced code blocks render through the affectUI CodeBlock (header with
 * language + copy button, capped height). Replacing <pre> — rather than
 * guessing block-vs-inline from the <code> props — keeps inline code on
 * the plain markdown styling exactly as before.
 */
function MarkdownPre({ children }: { children?: ReactNode }) {
  const child = Array.isArray(children)
    ? children.find((item) => isValidElement(item))
    : isValidElement(children) ? children : null;
  if (!child) return <pre>{children}</pre>;
  const props = child.props as { className?: string; children?: ReactNode };
  const language = /language-([\w-]+)/.exec(props.className ?? "")?.[1];
  return <CodeBlock code={markdownNodeText(props.children)} language={language} maxHeight={420} />;
}

const markdownComponents = { pre: MarkdownPre };

function RichMarkdown({ content, visualizations }: { content: string; visualizations: boolean }) {
  if (!visualizations || !content.includes("```chart")) return <ReactMarkdown remarkPlugins={[remarkGfm]} components={markdownComponents}>{content}</ReactMarkdown>;
  const parts: Array<{ text?: string; chart?: string }> = [];
  let cursor = 0;
  for (const match of content.matchAll(/```chart\s*([\s\S]*?)```/g)) {
    const index = match.index ?? 0;
    if (index > cursor) parts.push({ text: content.slice(cursor, index) });
    parts.push({ chart: match[1] }); cursor = index + match[0].length;
  }
  if (cursor < content.length) parts.push({ text: content.slice(cursor) });
  return <>{parts.map((part, index) => part.chart !== undefined ? <InlineChart key={index} source={part.chart} /> : <ReactMarkdown key={index} remarkPlugins={[remarkGfm]} components={markdownComponents}>{part.text}</ReactMarkdown>)}</>;
}

/**
 * One tool execution as an affectUI ToolCallCard. Returns the card element
 * directly (not a wrapper component) so ToolCallGroup can read each card's
 * status/duration props and fold the whole group into one summary line.
 */
/** Heuristic: in Assistant mode, obvious "make an image of…" messages become image-generation requests. */
function isImageGenerationRequest(text: string): boolean {
  return /\b(generate|create|make|draw|paint|design|render)\b[^.\n]{0,60}\b(image|photo|picture|illustration|drawing|artwork|painting)\b/i.test(text)
    || /\b(an?|the)\s+(image|photo|picture|illustration)\s+(of|showing|with)\b/i.test(text)
    || /\bdraw\s+(me|a|an|the)\b/i.test(text)
    || /(ছবি|ইমেজ)\s*(তৈরি|বানাও|বানিয়ে|আঁকো|আঁক|দাও|চাই)/.test(text)
    || /একটি\s+(সুন্দর\s+)?ছবি\s+আঁক/.test(text);
}

function toolCallCardForMessage(message: MessageDTO, retryRunId: string | null, onRetry?: (runId: string) => void, onOpenImage?: (attachment: AttachmentDTO) => void) {
  const name = message.toolName ?? "unknown_tool";
  const displayStatus = mapToolCallStatus(message.status);
  const startedAt = Date.parse(message.createdAt);
  const mediaAttachments = (message.attachments ?? []).filter((attachment) => attachment.mime.startsWith("image/") || attachment.mime.startsWith("video/"));
  const attachmentSrc = (attachment: AttachmentDTO) => (attachment.data.startsWith("http://") || attachment.data.startsWith("https://") ? attachment.data : `data:${attachment.mime};base64,${attachment.data}`);
  return (
    <ToolCallCard
      key={message.id}
      name={name}
      summary={message.status === "awaiting_approval" ? toolCallSummary(message.status) : (toolCallArgSummary(message.toolInput) ?? toolCallSummary(message.status))}
      icon={<ToolIcon name={name} />}
      status={displayStatus}
      args={message.toolInput ?? undefined}
      result={displayStatus === "error" ? undefined : (message.toolOutput ?? undefined)}
      media={mediaAttachments.length ? (
        <div className="message-attachments tool-attachments">
          {mediaAttachments.map((attachment, index) => (
            <figure key={`${attachment.name}-${index}`}>
              {attachment.mime.startsWith("video/") ? (
                <video controls playsInline preload="metadata" src={attachmentSrc(attachment)} aria-label={attachment.name} />
              ) : (
                <button type="button" className="attachment-open" onClick={() => onOpenImage?.(attachment)} aria-label={`View ${attachment.name} full size`}>
                  {/* eslint-disable-next-line @next/next/no-img-element -- data-URL generated image; next/image optimization does not apply */}
                  <img src={`data:${attachment.mime};base64,${attachment.data}`} alt={attachment.name} />
                </button>
              )}
              <figcaption>{attachment.name}{attachment.size > 0 ? ` · ${Math.round(attachment.size / 1024)} KB` : ""}</figcaption>
            </figure>
          ))}
        </div>
      ) : undefined}
      error={displayStatus === "error" ? (message.toolOutput ?? "The tool call failed.") : undefined}
      startedAt={Number.isFinite(startedAt) ? startedAt : undefined}
      onRetry={retryRunId && onRetry ? () => onRetry(retryRunId) : undefined}
    />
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
  const { listening, start: startSpeech, stop: stopSpeech } = useSpeechRecognition();
  const signature = actions.map((action) => action.id).join("|");
  const runId = actions[0]?.runId;
  // Reset per-batch state when the pending action set changes (render-phase
  // adjustment per React docs instead of an effect).
  const [syncedSignature, setSyncedSignature] = useState(signature);
  if (signature !== syncedSignature) {
    setSyncedSignature(signature);
    setDecisions({});
    setHeard("");
  }
  useEffect(() => { handled.current = false; }, [signature]);
  useEffect(() => {
    if (!preferences.voiceApproval || !actions.length || busy || handled.current || listening) return;
    startSpeech({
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
        setDecisions(next); stopSpeech();
        notify(`Voice command heard: ${decision === "approved" ? "approve" : "reject"}. Continuing the run.`);
        onResolve(runId, next);
      },
    });
  }, [preferences.voiceApproval, preferences.voiceLanguage, preferences.liveTranscript, signature, busy, actions, notify, onResolve, runId, startSpeech, stopSpeech, listening]);
  if (!actions.length) return null;
  const complete = actions.every((action) => decisions[action.id]);
  const setAll = (decision: "approved" | "rejected") => setDecisions(Object.fromEntries(actions.map((action) => [action.id, decision])));
  return (
    <section className="approval-dock">
      <header><div><ShieldCheck size={18} /><span><strong>Human approval required</strong><small>{actions.length} mutation{actions.length === 1 ? "" : "s"} paused the exact model run</small></span></div><div className="approval-bulk"><button onClick={() => setAll("approved")}><CheckCheck size={14} /> Approve all</button><button onClick={() => setAll("rejected")}><X size={14} /> Reject all</button></div></header>
      {preferences.voiceApproval && <div className="voice-approval-status"><Mic2 size={13} /><span>{listening ? "Listening for “approve” or “reject”…" : "Voice approval is enabled"}</span>{heard && preferences.liveTranscript && <q>{heard}</q>}</div>}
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
  onRetry,
  onResolve,
  onOpenProvider,
  onSelectModel,
  selection,
  onSelectionChange,
  projects,
  onSelectContext,
  project,
  preferences,
  notify,
  onOpenScreen,
  onOpenTab,
  hideContextPicker,
  onPreference,
  onRefresh,
  onRevert,
}: {
  session: SessionDTO;
  provider?: ProviderDTO;
  busy: boolean;
  onSend: (prompt: string, attachments: AttachmentDTO[], mode?: "fast" | "reasoning" | "direct") => void | Promise<boolean>;
  onRetry: (runId: string) => void;
  onResolve: (runId: string, decisions: Record<string, "approved" | "rejected">) => void;
  onOpenProvider: () => void;
  onSelectModel?: (model: string) => Promise<boolean> | boolean | void;
  selection?: ChatSelection;
  onSelectionChange?: (partial: Partial<ChatSelection>) => void;
  projects?: ProjectDTO[];
  onSelectContext?: (projectId: string) => void | Promise<void>;
  project: ProjectDTO;
  preferences: AppPreferences;
  notify: (message: string, error?: boolean) => void;
  onOpenScreen: (screen: MobileScreen) => void;
  /** Switch the main workspace tab (chat/files/runs/settings) — used by Jarvis navigation too. */
  onOpenTab?: (tab: "chat" | "files" | "runs" | "settings") => void;
  /** Hide only the project/context picker (standalone chatbot mode — model + mode controls stay). */
  hideContextPicker?: boolean;
  /** Quietly reload the workspace (used after direct image generation so the new message/file appears). */
  onRefresh?: () => void | Promise<unknown>;
  /** Rewind the conversation to just before a message; resolves false when the revert was rejected. */
  onRevert?: (message: MessageDTO) => Promise<boolean>;
  onPreference: (values: Partial<AppPreferences>) => Promise<boolean>;
}) {
  const [draft, setDraft] = useState("");
  const [attachments, setAttachments] = useState<AttachmentDTO[]>([]);
  const [suggestionUsage, setSuggestionUsage] = useState<SuggestionUsage>(EMPTY_SUGGESTION_USAGE);
  const usageRef = useRef(suggestionUsage);
  const usageLoadPendingRef = useRef(true);
  const usageDirtyRef = useRef(false);
  const [attachmentMenu, setAttachmentMenu] = useState(false);
  const [imageGenOpen, setImageGenOpen] = useState(false);
  const [imagePrompt, setImagePrompt] = useState("");
  const [imageSize, setImageSize] = useState<"1024x1024" | "1024x1792" | "1792x1024">("1024x1024");
  const [imageBusy, setImageBusy] = useState(false);
  const [imageError, setImageError] = useState("");
  const [lightbox, setLightbox] = useState<{ src: string; name: string } | null>(null);
  const [localMessages, setLocalMessages] = useState<MessageDTO[]>([]);
  const [revertArmedId, setRevertArmedId] = useState<string | null>(null);
  const [retryingId, setRetryingId] = useState<string | null>(null);
  const [scrollAway, setScrollAway] = useState(0);
  const [composerFocusTick, setComposerFocusTick] = useState(0);
  const [scrollBottomTick, setScrollBottomTick] = useState(0);
  const [model, setModel] = useState(provider?.model ?? session.model ?? "");
  const [models, setModels] = useState<string[]>([]);
  const [openMenu, setOpenMenu] = useState<"model" | "context" | null>(null);
  const isModelPickerOpen = openMenu === "model";
  const isContextPickerOpen = openMenu === "context";
  const [modelQuery, setModelQuery] = useState("");
  const [modelsLoading, setModelsLoading] = useState(false);
  const [projectPicker, setProjectPicker] = useState(false);
  const [recorderOpen, setRecorderOpen] = useState(false);
  const [speaking, setSpeaking] = useState(false);
  const [speakingId, setSpeakingId] = useState<string | null>(null);
  const [liveVoice, setLiveVoice] = useState(false);
  const liveVoiceRef = useRef(false);
  const liveListeningRef = useRef(false);
  const liveSpeakingRef = useRef(false);
  const liveSpokenIdRef = useRef<string | null>(null);
  const jarvisSpokenIdRef = useRef<string | null>(null);
  const photoInput = useRef<HTMLInputElement>(null);
  const cameraInput = useRef<HTMLInputElement>(null);
  const textInput = useRef<HTMLInputElement>(null);
  const promptInput = useRef<HTMLTextAreaElement>(null);
  const dictationBase = useRef("");
  const speech = useSpeechRecognition();
  const scrollRef = useRef<HTMLDivElement>(null);
  const messages = useMemo(() => {
    const byId = new Map<string, MessageDTO>();
    for (const message of session.messages ?? []) byId.set(message.id, message);
    for (const message of localMessages) {
      if (message.sessionId === session.id && !byId.has(message.id)) byId.set(message.id, message);
    }
    return [...byId.values()].sort((a, b) => a.sequence - b.sequence);
  }, [session.messages, localMessages, session.id]);

  const mode = selection?.mode ?? "direct";
  const openImage = useCallback((attachment: AttachmentDTO) => setLightbox({ src: `data:${attachment.mime};base64,${attachment.data}`, name: attachment.name }), []);

  /** Revert: delete this message and everything after it (two-tap confirm). User messages restore their text/attachments into the composer. */
  const handleRevertMessage = useCallback(async (message: MessageDTO) => {
    if (!onRevert || busy) return;
    if (revertArmedId !== message.id) {
      setRevertArmedId(message.id);
      notify("Tap Revert again to delete this message and everything after it");
      return;
    }
    setRevertArmedId(null);
    const reverted = await onRevert(message);
    if (!reverted) return;
    if (message.role === "user") {
      setDraft(message.content);
      setAttachments(message.attachments ?? []);
      setComposerFocusTick((tick) => tick + 1);
    }
    notify("Conversation reverted");
    setScrollBottomTick((tick) => tick + 1);
  }, [onRevert, busy, revertArmedId, notify]);

  /** Retry: failed/cancelled runs resume from saved state; a completed reply is regenerated by reverting to its user prompt and sending it again. */
  const handleRetryMessage = useCallback(async (message: MessageDTO) => {
    if (busy || retryingId) return;
    const run = message.runId ? session.runs?.find((item) => item.id === message.runId) : undefined;
    if (message.runId && (run?.status === "failed" || run?.status === "cancelled")) {
      onRetry(message.runId);
      return;
    }
    const index = messages.findIndex((item) => item.id === message.id);
    const userMessage = [...messages.slice(0, index)].reverse().find((item) => item.role === "user");
    if (!userMessage) { notify("No earlier user message to retry from", true); return; }
    if (!onRevert) { notify("Retry is unavailable here", true); return; }
    setRetryingId(message.id);
    try {
      const reverted = await onRevert(userMessage);
      if (!reverted) return;
      await onSend(userMessage.content, userMessage.attachments ?? [], mode);
    } finally {
      setRetryingId(null);
    }
  }, [busy, retryingId, session.runs, messages, onRetry, onRevert, onSend, mode, notify]);

  const generateImage = async () => {
    const prompt = imagePrompt.trim();
    if (!prompt || imageBusy) return;
    setImageBusy(true);
    setImageError("");
    try {
      const result = await parseApiResponse<{ message: MessageDTO }>(await apiFetch("/api/images/generate", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ sessionId: session.id, prompt, size: imageSize }),
      }));
      setLocalMessages((current) => [...current, result.message]);
      setImagePrompt("");
      setImageGenOpen(false);
      notify("Image generated");
      void onRefresh?.();
    } catch (error) {
      const detail = error instanceof Error ? error.message : "Image generation failed";
      setImageError(detail);
      notify(detail, true);
    } finally {
      setImageBusy(false);
    }
  };
  const pending = session.pendingActions ?? [];
  const latestRun = session.runs?.[0];
  const latestAssistant = [...messages].reverse().find((message) => message.role === "assistant" && message.content);
  const runDurationById = useMemo(() => new Map((session.runs ?? []).map((run) => [run.id, run.durationMs])), [session.runs]);
  const runningTool = [...messages].reverse().find((message) => message.role === "tool" && mapToolCallStatus(message.status) === "running");
  const thinkingPhases = ["Thinking", ...(runningTool?.toolName ? [`Running ${runningTool.toolName}`] : []), "Writing response"];
  const chatSuggestions = useMemo(
    () => buildChatSuggestions({ project, session, usage: suggestionUsage }),
    [project, session, suggestionUsage],
  );

  useEffect(() => {
    usageRef.current = suggestionUsage;
  }, [suggestionUsage]);

  useEffect(() => {
    let cancelled = false;
    usageLoadPendingRef.current = true;
    void loadSuggestionUsage()
      .then((loaded) => {
        if (cancelled) return;
        usageLoadPendingRef.current = false;
        const dirty = usageDirtyRef.current;
        usageDirtyRef.current = false;
        const next = dirty ? mergeSuggestionUsage(loaded, usageRef.current) : loaded;
        usageRef.current = next;
        setSuggestionUsage(next);
        if (dirty) void saveSuggestionUsage(next).catch(() => undefined);
      })
      .catch(() => {
        if (!cancelled) usageLoadPendingRef.current = false;
      });
    return () => { cancelled = true; };
  }, [project.id]);

  const scrollToBottom = (smooth = true) => {
    setScrollAway(0);
    const node = scrollRef.current;
    if (node) node.scrollTo({ top: node.scrollHeight, behavior: smooth ? "smooth" : "auto" });
  };

  const handleMessageScroll = () => {
    const node = scrollRef.current;
    if (!node) return;
    setScrollAway(Math.max(0, node.scrollHeight - node.scrollTop - node.clientHeight));
  };

  // Follow new messages only while pinned to the bottom (don't yank the
  // view away while the user is reading history).
  useEffect(() => {
    if (scrollAway > 160) return;
    const node = scrollRef.current;
    if (node) node.scrollTo({ top: node.scrollHeight, behavior: busy ? "smooth" : "auto" });
  }, [messages.length, busy, pending.length, scrollAway]);

  // Disarm the revert confirmation after a few seconds.
  useEffect(() => {
    if (!revertArmedId) return;
    const timer = window.setTimeout(() => setRevertArmedId(null), 3000);
    return () => window.clearTimeout(timer);
  }, [revertArmedId]);

  // After reverting to a user message, put the cursor back in the composer.
  useEffect(() => {
    if (composerFocusTick > 0) promptInput.current?.focus();
  }, [composerFocusTick]);

  // After a revert, jump back to the (new) bottom of the conversation.
  useEffect(() => {
    if (!scrollBottomTick) return;
    const node = scrollRef.current;
    if (node) node.scrollTo({ top: node.scrollHeight, behavior: "smooth" });
  }, [scrollBottomTick]);

  // Hardware/Escape back closes chat-local overlays first (capture phase,
  // before the workspace layer handler sees the event).
  useEffect(() => {
    const onBack = (event: Event) => {
      const consume = () => {
        // Timestamp guard: window is the event target, so listener order
        // is not guaranteed; the workspace handler checks this flag.
        (window as unknown as { __pocketBackHandledAt?: number }).__pocketBackHandledAt = Date.now();
        event.stopPropagation();
      };
      if (lightbox) { setLightbox(null); consume(); }
      else if (recorderOpen) { setRecorderOpen(false); consume(); }
      else if (imageGenOpen) { setImageGenOpen(false); consume(); }
      else if (attachmentMenu) { setAttachmentMenu(false); consume(); }
      else if (projectPicker) { setProjectPicker(false); consume(); }
      else if (openMenu) { setOpenMenu(null); consume(); }
    };
    window.addEventListener("pocket:back", onBack, true);
    return () => window.removeEventListener("pocket:back", onBack, true);
  }, [lightbox, recorderOpen, imageGenOpen, attachmentMenu, projectPicker, openMenu]);

  // Auto-grow the prompt box with its content (capped in CSS at 168px,
  // after which it scrolls internally) and collapse back when cleared.
  // pending.length is a dep so the height resets when the composer
  // remounts after an approval round-trip.
  useEffect(() => {
    const node = promptInput.current;
    if (!node) return;
    node.style.height = "auto";
    const next = Math.min(node.scrollHeight, 168);
    node.style.height = `${next}px`;
    node.style.overflowY = node.scrollHeight > 168 ? "auto" : "hidden";
  }, [draft, pending.length]);

  const persistSuggestionUsage = (next: SuggestionUsage) => {
    // Avoid overwriting stored history before the initial per-project load resolves.
    if (usageLoadPendingRef.current) return;
    void saveSuggestionUsage(next).catch(() => undefined);
  };

  const recordPromptUsage = (text: string) => {
    try {
      const next = addPromptUsage(usageRef.current, {
        text,
        projectId: project.id,
        at: new Date().toISOString(),
      });
      if (next === usageRef.current) return;
      usageDirtyRef.current = true;
      usageRef.current = next;
      setSuggestionUsage(next);
      persistSuggestionUsage(next);
    } catch {
      // Suggestion usage is best-effort and must never block sending.
    }
  };

  const recordClickUsage = (label: string, prompt: string) => {
    try {
      const next = addClickUsage(usageRef.current, {
        label,
        prompt,
        projectId: project.id,
        at: new Date().toISOString(),
      });
      if (next === usageRef.current) return;
      usageDirtyRef.current = true;
      usageRef.current = next;
      setSuggestionUsage(next);
      persistSuggestionUsage(next);
    } catch {
      // Suggestion usage is best-effort and must never block clicking a suggestion.
    }
  };

  const sendPrompt = (clean: string, sentAttachments: AttachmentDTO[]) => {
    recordPromptUsage(clean);
    // A refused request must not silently discard what the user composed.
    const restore = () => {
      setDraft((current) => (current ? current : clean));
      setAttachments((current) => (current.length ? current : sentAttachments));
    };
    try {
      const result = onSend(clean, sentAttachments, selection?.mode ?? "direct");
      if (result && typeof (result as Promise<boolean>).then === "function") {
        void (result as Promise<boolean>).then((ok) => { if (ok === false) restore(); }).catch(restore);
      }
    } catch {
      restore();
    }
  };

  /** Jarvis commands always go through the general-assistant (direct) mode. */
  const jarvisCommand = async (prompt: string): Promise<boolean> => {
    if (!provider) { notify("Connect a provider before using Jarvis.", true); return false; }
    if (busy || pending.length) { notify("Jarvis is busy with the current run."); return false; }
    recordPromptUsage(prompt);
    try {
      const result = onSend(prompt, [], "direct");
      const ok = result && typeof (result as Promise<boolean>).then === "function" ? await result : undefined;
      return ok !== false;
    } catch {
      return false;
    }
  };

  const submit = () => {
    const clean = draft.trim();
    if (!clean || busy || !provider || pending.length) return;
    if (mode === "direct" && !attachments.length && isImageGenerationRequest(clean)) {
      setImagePrompt(clean);
      setImageGenOpen(true);
      setDraft("");
      notify("Image request detected — review the prompt and tap Generate");
      return;
    }
    const sentAttachments = attachments;
    setDraft(""); setAttachments([]);
    sendPrompt(clean, sentAttachments);
  };

  // Keep the displayed model in sync when the provider/session default
  // changes; a user-picked model survives re-renders because the key only
  // changes with provider/model/session identity (render-phase adjustment).
  const modelSyncKey = `${provider?.id ?? ""}|${provider?.model ?? ""}|${session.model ?? ""}`;
  const [syncedModelKey, setSyncedModelKey] = useState(modelSyncKey);
  if (modelSyncKey !== syncedModelKey) {
    setSyncedModelKey(modelSyncKey);
    setModel(provider?.model ?? session.model ?? "");
  }

  const providerIdRef = useRef(provider?.id);
  useEffect(() => { providerIdRef.current = provider?.id; }, [provider?.id]);

  // Close pickers when the provider changes so a stale model list can't be applied to it.
  const [syncedProviderId, setSyncedProviderId] = useState(provider?.id);
  if (provider?.id !== syncedProviderId) {
    setSyncedProviderId(provider?.id);
    setOpenMenu(null);
    setModelQuery("");
  }

  // Outside-click / Escape dismissal for the header picker menus.
  useEffect(() => {
    if (!openMenu) return;
    const onPointerDown = (event: PointerEvent) => {
      if (!(event.target instanceof Element) || !event.target.closest(".chat-control-wrap")) setOpenMenu(null);
    };
    const onKeyDown = (event: KeyboardEvent) => { if (event.key === "Escape") setOpenMenu(null); };
    document.addEventListener("pointerdown", onPointerDown);
    document.addEventListener("keydown", onKeyDown);
    return () => { document.removeEventListener("pointerdown", onPointerDown); document.removeEventListener("keydown", onKeyDown); };
  }, [openMenu]);

  const openModelPicker = async () => {
    if (!provider || busy) return;
    if (isModelPickerOpen) { setOpenMenu(null); return; }
    const providerId = provider.id;
    setOpenMenu("model");
    setModelsLoading(true);
    try {
      const result = await parseApiResponse<{ models: string[] }>(await apiFetch("/api/providers/models", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ providerId }),
      }));
      if (providerIdRef.current !== providerId) return; // stale: provider changed mid-fetch
      setModels(Array.from(new Set([provider.model, ...(result.models ?? [])].filter(Boolean))));
    } catch (error) {
      if (providerIdRef.current === providerId) setModels(provider.model ? [provider.model] : []);
      notify(error instanceof Error ? error.message : "Could not fetch provider models", true);
    } finally {
      if (providerIdRef.current === providerId) setModelsLoading(false);
    }
  };

  const activeModel = provider?.model || model || "";
  const replyLabel = assistantLabel(provider);
  const filteredModels = modelQuery.trim()
    ? models.filter((item) => item.toLowerCase().includes(modelQuery.trim().toLowerCase()))
    : models;

  const chooseModel = async (next: string) => {
    setOpenMenu(null); setModelQuery("");
    if (!provider || busy || next === activeModel) return;
    if (onSelectModel) {
      const ok = await onSelectModel(next);
      if (ok === false) return;
    }
    setModel(next);
    onSelectionChange?.({ providerId: provider.id, model: next });
  };

  const jarvisPreset = { rounded: [1, 1], buttery: [.9, .9], airy: [1.15, 1.05], classy: [.82, .92], grounded: [.95, .82] }[preferences.voicePreset];
  /** Jarvis hands-free navigation ("open files", "open voice settings", "open runs", …). */
  const jarvisNavigate = (target: JarvisNavTarget) => {
    if (target === "chat" || target === "files" || target === "runs" || target === "settings") {
      onOpenTab?.(target);
      return;
    }
    if (target === "provider") {
      onOpenProvider();
      return;
    }
    if (target === "more") {
      onOpenScreen("more");
      return;
    }
    if (target === "dashboard") {
      onOpenScreen("dashboard");
      return;
    }
    if (target === "voice") onOpenScreen("voice");
    else if (target === "projects") onOpenScreen("projects");
    else if (target === "personalize") onOpenScreen("personalize");
    else if (target === "memory") onOpenScreen("memory");
    else if (target === "privacy") onOpenScreen("privacy");
    else if (target === "capabilities") onOpenScreen("capabilities");
  };

  const jarvis = useJarvisAssistant({
    language: preferences.dictationLanguage === "auto" ? preferences.voiceLanguage : preferences.dictationLanguage,
    voiceLanguage: preferences.voiceLanguage,
    pitch: jarvisPreset[0],
    rate: jarvisPreset[1] * preferences.speechRate,
    onCommand: jarvisCommand,
    onNavigate: jarvisNavigate,
    notify,
  });

  const toggleJarvis = () => {
    if (jarvis.state !== "off") { jarvis.stop(); return; }
    if (!provider) { notify("Connect a provider before using Jarvis.", true); return; }
    if (speech.listening) speech.stop();
    if (liveVoice) stopLiveVoice();
    const latest = [...messages].reverse().find((message) => message.role === "assistant" && message.content);
    jarvisSpokenIdRef.current = latest?.id ?? null;
    jarvis.start();
  };

  const dictate = () => {
    if (jarvis.state !== "off") jarvis.stop();
    if (speech.listening) { speech.stop(); return; }
    dictationBase.current = draft;
    speech.start({
      language: preferences.dictationLanguage === "auto" ? preferences.voiceLanguage : preferences.dictationLanguage,
      continuous: true,
      onError: (message) => notify(message, true),
      onTranscript: (text) => setDraft(`${dictationBase.current}${dictationBase.current && text ? " " : ""}${text}`),
    });
  };

  const speakText = useCallback((content: string) => content.replace(/```[\s\S]*?```/g, " Code block omitted from speech. ").slice(0, 8000), []);

  const voicePreset = useCallback(() => ({ rounded: [1, 1], buttery: [.9, .9], airy: [1.15, 1.05], classy: [.82, .92], grounded: [.95, .82] }[preferences.voicePreset]), [preferences.voicePreset]);

  const stopSpeakingMessage = useCallback(async () => {
    await stopDeviceSpeech().catch(() => undefined);
    setSpeaking(false);
    setSpeakingId(null);
  }, []);

  /** Read one assistant message aloud (wired to the affectUI MessageActions speak button). */
  const speakMessage = useCallback(async (message: MessageDTO) => {
    if (!isDeviceSpeechAvailable()) { notify("Speech synthesis is unavailable on this device.", true); return; }
    if (speakingId === message.id) { await stopSpeakingMessage(); return; }
    await stopDeviceSpeech().catch(() => undefined);
    const preset = voicePreset();
    setSpeaking(true);
    setSpeakingId(message.id);
    try {
      await speakDeviceText({
        text: speakText(message.content),
        language: preferences.voiceLanguage,
        pitch: preset[0],
        rate: preset[1] * preferences.speechRate,
      });
    } catch (error) {
      notify(error instanceof Error ? error.message : "Speech synthesis failed.", true);
    } finally {
      setSpeaking(false);
      setSpeakingId((current) => (current === message.id ? null : current));
    }
  }, [speakingId, preferences, notify, stopSpeakingMessage, voicePreset, speakText]);

  const handleMessageSpeak = useCallback((message: MessageDTO, playing: boolean) => {
    if (playing) void speakMessage(message);
    else if (speakingId === message.id) void stopSpeakingMessage();
  }, [speakingId, speakMessage, stopSpeakingMessage]);

  const speakLatest = async () => {
    if (speaking) { await stopSpeakingMessage(); return; }
    const latest = [...messages].reverse().find((message) => message.role === "assistant" && message.content);
    if (!latest) { notify("There is no assistant response to read yet."); return; }
    await speakMessage(latest);
  };

  const stopLiveVoice = () => {
    liveVoiceRef.current = false;
    liveListeningRef.current = false;
    liveSpeakingRef.current = false;
    setLiveVoice(false);
    speech.stop();
    void stopDeviceSpeech().catch(() => undefined);
    setSpeaking(false);
    setSpeakingId(null);
  };

  function beginLiveListening() {
    if (!liveVoiceRef.current || liveListeningRef.current || liveSpeakingRef.current || busy || pending.length || !provider) return;
    liveListeningRef.current = true;
    speech.start({
      language: preferences.dictationLanguage === "auto" ? preferences.voiceLanguage : preferences.dictationLanguage,
      continuous: false,
      onError: (message) => {
        liveListeningRef.current = false;
        if (liveVoiceRef.current) { notify(message, true); stopLiveVoice(); }
      },
      onTranscript: (text, final) => {
        if (!final) return;
        liveListeningRef.current = false;
        if (!liveVoiceRef.current) return;
        const prompt = text.trim();
        if (!prompt) { beginLiveListening(); return; }
        sendPrompt(prompt, []);
      },
    });
  }

  const startLiveVoice = () => {
    if (jarvis.state !== "off") jarvis.stop();
    if (!provider) { notify("Configure an AI provider before starting a voice conversation.", true); return; }
    if (!speech.supported) { notify("Speech recognition is not available in this browser or Android WebView.", true); return; }
    if (!isDeviceSpeechAvailable()) { notify("Speech synthesis is unavailable on this device.", true); return; }
    const latest = [...messages].reverse().find((message) => message.role === "assistant" && message.content);
    liveSpokenIdRef.current = latest?.id ?? null;
    liveVoiceRef.current = true;
    setLiveVoice(true);
    notify("Live voice conversation started. Speak after the reply.");
  };

  useEffect(() => {
    if (!liveVoice) { liveVoiceRef.current = false; return; }
    if (busy || pending.length || liveSpeakingRef.current) return;
    const latest = [...messages].reverse().find((message) => message.role === "assistant" && message.content);
    if (latest && liveSpokenIdRef.current !== latest.id) {
      liveSpokenIdRef.current = latest.id;
      liveSpeakingRef.current = true;
      const preset = voicePreset();
      setSpeaking(true);
      setSpeakingId(latest.id);
      speakDeviceText({
        text: speakText(latest.content),
        language: preferences.voiceLanguage,
        pitch: preset[0],
        rate: preset[1] * preferences.speechRate,
      })
        .catch((error) => notify(error instanceof Error ? error.message : "Speech synthesis failed.", true))
        .finally(() => {
          liveSpeakingRef.current = false;
          setSpeaking(false);
          setSpeakingId((current) => (current === latest.id ? null : current));
          if (liveVoiceRef.current) beginLiveListening();
        });
      return;
    }
    beginLiveListening();
    // eslint-disable-next-line react-hooks/exhaustive-deps -- loop is driven by ref/state guards, not closure identity
  }, [liveVoice, busy, pending.length, messages]);

  // Jarvis: speak the reply to a Jarvis command once it lands, then resume wake listening.
  useEffect(() => {
    if (jarvis.state !== "thinking") return;
    const latest = [...messages].reverse().find((message) => message.role === "assistant" && message.content);
    if (latest && jarvisSpokenIdRef.current !== latest.id) {
      jarvisSpokenIdRef.current = latest.id;
      void jarvis.speakReply(latest.content);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps -- driven by thinking state + messages, mirroring live voice
  }, [jarvis.state, messages]);

  useEffect(() => () => {
    liveVoiceRef.current = false;
    void stopDeviceSpeech().catch(() => undefined);
  }, []);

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

  const messageTimeline = useMemo(() => {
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
    <ToolCallGroup key={`tool-group-${gi}`} className="tool-timeline" defaultOpen={group.items.some((m) => mapToolCallStatus(m.status) !== "success" || (m.attachments ?? []).some((a) => a.mime.startsWith("image/") || a.mime.startsWith("video/")))}>
      {group.items.map((m) => toolCallCardForMessage(m, toolRetryRunId(m, latestRun), onRetry, openImage))}
    </ToolCallGroup>
  ) : (
    <article key={group.items[0].id} className={`chat-message ${group.items[0].role}`} data-ui-message={group.items[0].role === "assistant" ? "true" : undefined}>
      <div className="message-avatar">{group.items[0].role === "user" ? <User size={15} /> : <Bot size={15} />}</div>
      <div className="message-body"><div className="message-meta"><strong>{group.items[0].role === "user" ? "You" : replyLabel}</strong><time>{new Date(group.items[0].createdAt).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}</time></div>{group.items[0].attachments?.length ? <div className="message-attachments">{group.items[0].attachments.map((attachment, index) => <figure key={`${attachment.name}-${index}`}>
              {attachment.mime.startsWith("video/") ? (
                <video controls playsInline preload="metadata" src={attachment.data.startsWith("http://") || attachment.data.startsWith("https://") ? attachment.data : `data:${attachment.mime};base64,${attachment.data}`} aria-label={attachment.name} />
              ) : (
                <>
                  <button type="button" className="attachment-open" onClick={() => openImage(attachment)} aria-label={`View ${attachment.name} full size`}>
                  {/* eslint-disable-next-line @next/next/no-img-element -- data-URL attachment thumbnails; next/image optimization does not apply */}
                  <img src={`data:${attachment.mime};base64,${attachment.data}`} alt={attachment.name} />
                  </button>
                </>
              )}
              <figcaption>{attachment.name} · {Math.round(attachment.size / 1024)} KB</figcaption></figure>)}</div> : null}{group.items[0].id === latestAssistant?.id && group.items[0].runId && formatThoughtDuration(runDurationById.get(group.items[0].runId)) ? <div className="thought-line"><ThinkingLoader done size="sm" variant="plain" doneLabel={formatThoughtDuration(runDurationById.get(group.items[0].runId)) ?? undefined} /></div> : null}<div className="markdown"><RichMarkdown content={group.items[0].content} visualizations={preferences.inlineVisualizations} /></div>{group.items[0].role === "assistant" ? (
              <MessageActions
                text={group.items[0].content}
                actions={busy ? ["copy", "speak"] : ["copy", "retry", "speak", "revert"]}
                retrying={retryingId === group.items[0].id}
                onRetry={() => void handleRetryMessage(group.items[0])}
                revertArmed={revertArmedId === group.items[0].id}
                onRevert={() => void handleRevertMessage(group.items[0])}
                speaking={speakingId === group.items[0].id}
                onSpeak={(playing) => handleMessageSpeak(group.items[0], playing)}
              />
            ) : (
              <MessageActions
                text={group.items[0].content}
                actions={busy ? ["copy"] : ["copy", "revert"]}
                quiet={false}
                revertArmed={revertArmedId === group.items[0].id}
                onRevert={() => void handleRevertMessage(group.items[0])}
              />
            )}</div>
    </article>
  ));
  }, [messages, latestRun, onRetry, openImage, latestAssistant, runDurationById, preferences, replyLabel, busy, retryingId, revertArmedId, speakingId, handleMessageSpeak, handleRetryMessage, handleRevertMessage]);

  return (
    <div className="chat-view" data-theme="dark">
      <div className={hideContextPicker ? "chat-control-bar chat-control-bar--no-context" : "chat-control-bar"} aria-label="Model, mode and context controls">
        <div className="chat-control-wrap chat-control-model">
          <button type="button" className="chat-control-button" onClick={openModelPicker} disabled={!provider || busy} aria-haspopup="true" aria-expanded={isModelPickerOpen} aria-label={`Model: ${activeModel || "Select model"}. Tap to change model`}><Cpu size={15} /><span title={activeModel || "Select model"}>{activeModel || "Select model"}</span><ChevronDown size={14} /></button>
          {isModelPickerOpen && <div className="model-picker-menu chat-control-menu" aria-label="Available models">
            <label className="model-picker-search"><Search size={14} /><input value={modelQuery} onChange={(event) => setModelQuery(event.target.value)} placeholder="Search models…" aria-label="Search models" /></label>
            {modelsLoading ? <div className="model-picker-status"><LoaderCircle className="spin" size={14} /> Loading models…</div> : filteredModels.length ? filteredModels.map((item) => <button key={item} type="button" aria-current={item === activeModel ? "true" : undefined} aria-label={`Select model ${item}`} className={item === activeModel ? "active" : ""} onClick={() => chooseModel(item)}><span>{item}</span>{item === activeModel && <Check size={14} />}</button>) : <div className="model-picker-status">No models match. Add one in provider settings.</div>}
          </div>}
        </div>
        <SegmentedControl
          className="chat-mode-segmented"
          aria-label="Chat mode: Assistant (general chat, no tools), Fast, or Reasoning"
          size="sm"
          variant="tray"
          disabled={busy}
          value={mode}
          options={[{ value: "direct", label: "Assistant" }, { value: "fast", label: "Fast" }, { value: "reasoning", label: "Reasoning" }]}
          onChange={(value) => onSelectionChange?.({ mode: value })}
        />
        {!hideContextPicker && (<div className="chat-control-wrap chat-control-context">
          <button type="button" className="chat-control-button" onClick={() => setOpenMenu(isContextPickerOpen ? null : "context")} disabled={busy} aria-haspopup="true" aria-expanded={isContextPickerOpen} aria-label={`Context: ${project.name}. Tap to switch context`}><span title={project.name}>{project.name}</span><ChevronDown size={14} /></button>
          {isContextPickerOpen && <div className="model-picker-menu chat-control-menu context-picker-menu" aria-label="Select context">{(projects?.length ? projects : [project]).map((item) => <button key={item.id} type="button" aria-current={item.id === project.id ? "true" : undefined} aria-label={`Select context ${item.name}`} className={item.id === project.id ? "active" : ""} onClick={async () => { setOpenMenu(null); if (item.id !== project.id) await onSelectContext?.(item.id); }}><span>{item.name}</span>{item.id === project.id && <Check size={14} />}</button>)}</div>}
        </div>)}
      </div>
      <div className="message-scroll-wrap">
      <div className="message-scroll" ref={scrollRef} onScroll={handleMessageScroll}>
        {!messages.length ? <div className="empty-chat">
          <GridPattern className="empty-grid-pattern" width={34} height={34} strokeDasharray="3 3" />
          <div className="empty-orbit"><Bot size={28} /><span /><span /></div>
          <span className="eyebrow">GROUNDED FROM THE FIRST CALL</span>
          <h2>What should we<br /><SparklesText sparklesCount={7} colors={{ first: "#ff9a5c", second: "#ffd29d" }}><AuroraText colors={["#ff7849", "#ffb020", "#ffd29d", "#ff5c39"]}>work through?</AuroraText></SparklesText></h2>
          {mode === "direct" ? <p>Ask anything — explanations, writing, ideas, everyday help. This general assistant chat has no tools; switch to <strong>Fast</strong> or <strong>Reasoning</strong> to work on <strong>{project.name}</strong> files.</p> : <p>The agent can inspect and change <strong>{project.name}</strong>. Every edit pauses here for your review.</p>}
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
              {chatSuggestions.map((suggestion, index) => (
                <BlurFade key={`${suggestion.label}-${index}`} delay={index * 0.07} duration={0.45} className="suggestion-fade">
                  <button
                    onClick={() => {
                      setDraft(suggestion.prompt);
                      recordClickUsage(suggestion.label, suggestion.prompt);
                    }}
                    aria-label={`Suggestion ${index + 1}: ${suggestion.label}`}
                  >
                    <span>0{index + 1}</span>
                    <strong>{suggestion.label}</strong>
                    <ArrowUp size={15} />
                  </button>
                </BlurFade>
              ))}
            </div>
          )}
          <div className="empty-boundary">
            <CircleDashed size={14} /> Static checks only. No shell, Git, emulator, or fabricated test output.
          </div>
        </div> : <div className="message-list">
          <div className="conversation-start"><span />SESSION START · {new Date(session.createdAt).toLocaleDateString(undefined, { month: "short", day: "numeric" })}<span /></div>
          {messageTimeline}
          {busy && <div className="agent-working-tlc"><ThinkingLoader phases={thinkingPhases} loop interval={2400} /></div>}
          {!busy && latestRun?.status === "failed" && <div className="run-error"><CircleAlert size={18} /><div><strong>Last run stopped</strong><p>{latestRun.error ?? "The provider ended the run unexpectedly."}</p><button className="button button-ghost small" onClick={() => onRetry(latestRun.id)}><RotateCcw size={14} /> Retry</button></div></div>}
        </div>}
      </div>
      {scrollAway > 160 && messages.length > 0 && <button type="button" className="scroll-down-button" onClick={() => scrollToBottom()} aria-label="Scroll to latest message"><ArrowDown size={17} /></button>}
      </div>
      {pending.length ? <ApprovalDock actions={pending} busy={busy} onResolve={onResolve} preferences={preferences} notify={notify} /> : <div className="composer-wrap">
        <div className={`composer ${busy ? "is-busy" : ""}`}>
          {attachmentMenu && <div className="attachment-menu"><button onClick={() => textInput.current?.click()}><FileUp size={17} /><span>Upload text</span></button><button onClick={() => photoInput.current?.click()}><ImagePlus size={17} /><span>Photos</span></button><button onClick={() => cameraInput.current?.click()}><Camera size={17} /><span>Camera</span></button><button onClick={() => setProjectPicker((value) => !value)}><Files size={17} /><span>Project file</span></button><button onClick={() => { setImageGenOpen((value) => !value); setAttachmentMenu(false); }}><Sparkles size={17} /><span>Create image</span></button><button onClick={() => { setRecorderOpen(true); setAttachmentMenu(false); }}><Video size={17} /><span>Record video</span></button><button onClick={() => { onOpenScreen("connectors"); setAttachmentMenu(false); }}><Network size={17} /><span>Connectors</span></button><button onClick={() => onPreference({ webSearch: !preferences.webSearch })}><Globe2 size={17} /><span>Web search {preferences.webSearch ? "on" : "off"}</span></button><button onClick={() => onOpenScreen("memory")}><Bot size={17} /><span>Memory</span></button></div>}
          {projectPicker && <div className="attachment-project-picker">{project.files.map((file) => <button key={file.id} onClick={() => insertProjectFile(file.path)}><FileCode2 size={13} />{file.path}<Plus size={12} /></button>)}</div>}
          {imageGenOpen && <div className="image-gen-panel">
            <div className="image-gen-head"><Sparkles size={15} /><strong>Create image</strong><button type="button" onClick={() => setImageGenOpen(false)} aria-label="Close image generator"><X size={14} /></button></div>
            <textarea value={imagePrompt} onChange={(event) => setImagePrompt(event.target.value)} placeholder="Describe the image… e.g. a red fox under neon signs in rainy Tokyo" aria-label="Image prompt" rows={2} maxLength={2000} disabled={imageBusy} />
            <div className="image-gen-row">
              <div className="image-gen-sizes" role="group" aria-label="Image size">
                <button type="button" aria-pressed={imageSize === "1024x1024"} className={imageSize === "1024x1024" ? "active" : ""} onClick={() => setImageSize("1024x1024")}>Square</button>
                <button type="button" aria-pressed={imageSize === "1024x1792"} className={imageSize === "1024x1792" ? "active" : ""} onClick={() => setImageSize("1024x1792")}>Portrait</button>
                <button type="button" aria-pressed={imageSize === "1792x1024"} className={imageSize === "1792x1024" ? "active" : ""} onClick={() => setImageSize("1792x1024")}>Wide</button>
              </div>
              <button type="button" className="button button-primary small image-gen-go" onClick={generateImage} disabled={imageBusy || !imagePrompt.trim() || busy || !provider}>{imageBusy ? <LoaderCircle className="spin" size={14} /> : <Sparkles size={14} />} {imageBusy ? "Creating…" : "Generate"}</button>
            </div>
            {imageError && <p className="image-gen-error" role="alert">{imageError}</p>}
            <p className="image-gen-note">Uses the connected provider image model (OpenAI-compatible only, e.g. gpt-image-1). The result appears here in chat{project.id ? " and is saved under assets/ in Files" : ""}.</p>
          </div>}
          {attachments.length > 0 && <div className="composer-attachments">{attachments.map((attachment, index) => <figure key={`${attachment.name}-${index}`}>
            {/* eslint-disable-next-line @next/next/no-img-element -- data-URL attachment thumbnails; next/image optimization does not apply */}
            <img src={`data:${attachment.mime};base64,${attachment.data}`} alt={attachment.name} />
            <button onClick={() => setAttachments((current) => current.filter((_, itemIndex) => itemIndex !== index))} aria-label={`Remove ${attachment.name}`}><X size={12} /></button><figcaption>{attachment.name}</figcaption></figure>)}{attachments.length > 1 && <button className="clear-attachments" onClick={() => setAttachments([])} aria-label="Clear all attachments">Clear all</button>}</div>}
          {speech.listening && <div className="dictation-status"><span className="dictation-pulse"><Mic2 size={14} /></span><span>Listening… speak naturally{preferences.liveTranscript ? "; interim words appear above" : ""}</span><button onClick={speech.stop}><Square size={12} /> Stop</button></div>}
          {liveVoice && <div className="dictation-status"><span className="dictation-pulse"><PhoneCall size={14} /></span><span>{speaking ? "Speaking the reply…" : busy ? "Thinking…" : "Live voice conversation — speak when ready"}</span><button onClick={stopLiveVoice}><PhoneOff size={12} /> End</button></div>}
          {jarvis.state !== "off" && <div className={`dictation-status jarvis-status jarvis-${jarvis.state}`}><span className="jarvis-orb" /><span>{jarvis.state === "listening" ? jarvis.preview : jarvis.state === "awake" ? `Jarvis: ${jarvis.preview}` : jarvis.state === "thinking" ? "Jarvis is thinking…" : "Jarvis is speaking…"}</span><button onClick={toggleJarvis} aria-label="Stop Jarvis"><Square size={12} /> Stop</button></div>}
          <input ref={photoInput} hidden type="file" accept="image/*" multiple onChange={imageSelected} /><input ref={cameraInput} hidden type="file" accept="image/*" capture="environment" onChange={imageSelected} /><input ref={textInput} hidden type="file" accept=".txt,.md,.json,.js,.jsx,.ts,.tsx,.css,.html,.xml,.kt,.kts,.py,.csv,text/*" onChange={textSelected} />
          <textarea ref={promptInput} value={draft} onChange={(event) => setDraft(event.target.value)} onKeyDown={(event) => {
            if (event.key === "Enter" && !event.shiftKey) { event.preventDefault(); submit(); }
          }} placeholder={provider ? mode === "direct" ? `Ask ${provider.name} anything…` : `Give ${provider.name} a grounded coding task…` : "Connect a provider to start…"} aria-label="Task prompt" disabled={!provider || busy} rows={1} maxLength={20000} />
          <div className="composer-bottom"><div className="composer-tools"><button className={attachmentMenu ? "active" : ""} onClick={() => setAttachmentMenu((value) => !value)} aria-label="Add attachment"><Paperclip size={16} /></button><button onClick={() => onOpenScreen("memory")} aria-label="Memory and agent persona"><Bot size={16} /></button><button className={speech.listening ? "active listening" : ""} onClick={dictate} aria-label={speech.listening ? "Stop dictation" : "Dictate task"}><Mic2 size={16} /></button>{preferences.jarvisWakeWord ? <button className={jarvis.state !== "off" ? "active listening jarvis-active" : ""} onClick={toggleJarvis} aria-label={jarvis.state !== "off" ? "Stop Jarvis" : "Start Jarvis wake-word assistant"} disabled={!provider}><Sparkles size={16} /></button> : null}<button className={speaking ? "active" : ""} onClick={speakLatest} aria-label={speaking ? "Stop reading response" : "Read latest response"}><AudioLines size={16} /></button><button className={liveVoice ? "active listening" : ""} onClick={liveVoice ? stopLiveVoice : startLiveVoice} aria-label={liveVoice ? "Stop live voice conversation" : "Start live voice conversation"}>{liveVoice ? <PhoneOff size={16} /> : <PhoneCall size={16} />}</button></div><span className="composer-model-label" title={activeModel || "No model selected"}>{activeModel || "No model selected"}</span>{busy ? <button className="send-button stop-button" onClick={async () => { try { await parseApiResponse(await apiFetch("/api/agent/stop", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ sessionId: session?.id }) })); notify("Run stopped"); } catch (e) { notify(e instanceof Error ? e.message : "Could not stop", true); } }} aria-label="Stop run"><Square size={18} /></button> : <button className="send-button" onClick={submit} disabled={!draft.trim() || busy || !provider} aria-label="Send task">{busy ? <LoaderCircle className="spin" size={17} /> : <ArrowUp size={18} />}</button>}</div>
          <BorderBeam size={64} duration={7} colorFrom="#ff7849" colorTo="#ffb020" borderWidth={1.5} />
        </div>
        <p className="composer-disclaimer">{mode === "direct" ? "Assistant mode is plain conversation — no tools, no file changes." : "Mutations always require approval."} Provider: {provider?.name ?? "None"} · Model: {activeModel || "None"}</p>
      </div>}
      {lightbox && (
        <div className="image-lightbox" role="dialog" aria-modal="true" aria-label={`Image viewer: ${lightbox.name}`} onClick={() => setLightbox(null)}>
          {/* eslint-disable-next-line @next/next/no-img-element -- full-size data-URL image viewer; next/image optimization does not apply */}
          <img src={lightbox.src} alt={lightbox.name} />
          <div className="image-lightbox-bar" onClick={(event) => event.stopPropagation()}>
            <span>{lightbox.name}</span>
            <a className="image-lightbox-dl" href={lightbox.src} download={lightbox.name} aria-label={`Download ${lightbox.name}`}><Download size={16} /> Download</a>
            <button type="button" onClick={() => setLightbox(null)} aria-label="Close image viewer"><X size={16} /></button>
          </div>
        </div>
      )}
      <VideoRecorder open={recorderOpen} onClose={() => setRecorderOpen(false)} notify={notify} />
    </div>
  );
}
