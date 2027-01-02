"use client";

import { useMemo, useState } from "react";
import {
  Activity,
  ArrowDownToLine,
  Check,
  ChevronDown,
  CircleAlert,
  Clock3,
  Coins,
  LoaderCircle,
  ShieldCheck,
  Wrench,
} from "lucide-react";
import type { RunDTO, SessionDTO } from "@/lib/types";
import { apiUrl } from "@/lib/api-client";
import { MagicCard } from "./magicui/magic-card";
import { NumberTicker } from "./magicui/number-ticker";
import { Button } from "./ui/button";

function duration(ms: number) {
  if (ms < 1000) return `${ms} ms`;
  if (ms < 60_000) return `${(ms / 1000).toFixed(1)} s`;
  return `${Math.floor(ms / 60_000)}m ${Math.round((ms % 60_000) / 1000)}s`;
}

function StatusIcon({ status }: { status: string }) {
  if (status === "completed") return <Check size={14} />;
  if (status === "failed") return <CircleAlert size={14} />;
  if (status === "awaiting_approval") return <ShieldCheck size={14} />;
  return <LoaderCircle className="spin" size={14} />;
}

export function RunsView({ session }: { session: SessionDTO }) {
  const [filter, setFilter] = useState("all");
  const [expanded, setExpanded] = useState<string | null>(session.runs?.[0]?.id ?? null);
  const runs = useMemo(() => (session.runs ?? []).filter((run) => filter === "all" || run.status === filter), [session.runs, filter]);
  const totals = (session.runs ?? []).reduce((sum, run) => ({ input: sum.input + run.inputTokens, output: sum.output + run.outputTokens, steps: sum.steps + run.steps }), { input: 0, output: 0, steps: 0 });
  const tools = (id: string) => (session.messages ?? []).filter((message) => message.runId === id && message.role === "tool");
  return (
    <div className="runs-view">
      <header className="runs-header"><div><span className="eyebrow">PERSISTENT EXECUTION JOURNAL</span><h2>Run history</h2><p>Every model call and tool result is tied to this session.</p></div><Button asChild variant="outline" size="sm"><a href={apiUrl(`/api/export?sessionId=${session.id}&format=json`)}><ArrowDownToLine size={15} /> Export JSON</a></Button></header>
      <div className="run-stats">
        <MagicCard gradientFrom="#ff7849" gradientTo="#ffb020" gradientColor="#ff7849" gradientOpacity={0.16}><div className="run-stat-inner"><Activity size={17} /><span><strong><NumberTicker value={session.runs?.length ?? 0} /></strong><small>Total runs</small></span></div></MagicCard>
        <MagicCard gradientFrom="#ff7849" gradientTo="#ffb020" gradientColor="#ff7849" gradientOpacity={0.16}><div className="run-stat-inner"><Wrench size={17} /><span><strong><NumberTicker value={totals.steps} /></strong><small>Model steps</small></span></div></MagicCard>
        <MagicCard gradientFrom="#ff7849" gradientTo="#ffb020" gradientColor="#ff7849" gradientOpacity={0.16}><div className="run-stat-inner"><Coins size={17} /><span><strong><NumberTicker value={totals.input} /></strong><small>Input tokens</small></span></div></MagicCard>
        <MagicCard gradientFrom="#ff7849" gradientTo="#ffb020" gradientColor="#ff7849" gradientOpacity={0.16}><div className="run-stat-inner"><Coins size={17} /><span><strong><NumberTicker value={totals.output} /></strong><small>Output tokens</small></span></div></MagicCard>
      </div>
      <div className="run-filter">{["all", "completed", "awaiting_approval", "failed"].map((value) => <button key={value} className={filter === value ? "active" : ""} onClick={() => setFilter(value)}>{value.replaceAll("_", " ")}<span>{value === "all" ? session.runs?.length ?? 0 : session.runs?.filter((run) => run.status === value).length ?? 0}</span></button>)}</div>
      <div className="run-list">{runs.map((run) => <RunRow key={run.id} run={run} expanded={expanded === run.id} onToggle={() => setExpanded(expanded === run.id ? null : run.id)} tools={tools(run.id)} />)}{!runs.length && <div className="empty-runs"><Activity size={28} /><h3>{session.runs?.length ? "No runs in this filter" : "No runs yet"}</h3><p>{session.runs?.length ? "Choose another status to inspect the session journal." : "Send a grounded task from Chat. Provider usage and tool evidence will appear here."}</p></div>}</div>
    </div>
  );
}

function RunRow({ run, expanded, onToggle, tools }: { run: RunDTO; expanded: boolean; onToggle: () => void; tools: SessionDTO["messages"] }) {
  return <article className={`run-row status-${run.status}`}>
    <button className="run-summary" onClick={onToggle}>
      <span className="run-status-icon"><StatusIcon status={run.status} /></span>
      <span className="run-main"><strong>{run.status.replaceAll("_", " ")}</strong><small>{new Date(run.startedAt).toLocaleString([], { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" })} · {run.model}</small></span>
      <span className="run-metric"><strong>{run.steps}</strong><small>steps</small></span>
      <span className="run-metric"><strong>{run.inputTokens + run.outputTokens}</strong><small>tokens</small></span>
      <span className="run-metric"><Clock3 size={13} /><strong>{duration(run.durationMs)}</strong></span>
      <ChevronDown className={expanded ? "rotated" : ""} size={16} />
    </button>
    {expanded && <div className="run-detail">
      <div className="run-id"><span>RUN ID</span><code>{run.id}</code></div>
      <div className="usage-split"><span><small>INPUT</small><strong>{run.inputTokens.toLocaleString()}</strong></span><span><small>OUTPUT</small><strong>{run.outputTokens.toLocaleString()}</strong></span><span><small>COMPLETED</small><strong>{run.completedAt ? new Date(run.completedAt).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" }) : "—"}</strong></span></div>
      {run.error && <div className="run-detail-error"><CircleAlert size={15} /><p>{run.error}</p></div>}
      <div className="tool-ledger"><span>TOOL LEDGER · {tools?.length ?? 0}</span>{tools?.map((message) => <details key={message.id}><summary><Wrench size={13} /><strong>{message.toolName}</strong><span className={`tool-state state-${message.status}`}>{message.status.replaceAll("_", " ")}</span><ChevronDown size={13} /></summary><pre>{message.toolOutput ?? "No output"}</pre></details>)}{!tools?.length && <p>No tools were called in this run.</p>}</div>
    </div>}
  </article>;
}
