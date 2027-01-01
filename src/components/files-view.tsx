"use client";

import { useMemo, useRef, useState } from "react";
import {
  Check,
  ChevronRight,
  CircleAlert,
  File,
  FileCode2,
  FilePlus2,
  Folder,
  LoaderCircle,
  Play,
  RotateCcw,
  Save,
  Search,
  X,
} from "lucide-react";
import type { BootstrapDTO, FileDTO, ProjectDTO } from "@/lib/types";
import { apiFetch, parseApiResponse } from "@/lib/api-client";
import { highlightCode } from "@/lib/syntax-highlight";

function languageFor(path: string) {
  const extension = path.split(".").pop()?.toLowerCase();
  return ({ ts: "TypeScript", tsx: "TypeScript React", js: "JavaScript", json: "JSON", md: "Markdown", kt: "Kotlin", xml: "XML", css: "CSS", html: "HTML" } as Record<string, string>)[extension ?? ""] ?? "Plain text";
}

export function FilesView({
  project,
  selectedPath,
  onSelect,
  onFileSaved,
  onWorkspace,
}: {
  project: ProjectDTO;
  selectedPath: string | null;
  onSelect: (path: string) => void;
  onFileSaved: (file: FileDTO) => void;
  onWorkspace: (workspace: BootstrapDTO) => void;
}) {
  const [query, setQuery] = useState("");
  const [draft, setDraft] = useState("");
  const [busy, setBusy] = useState<"save" | "create" | "check" | null>(null);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [creating, setCreating] = useState(false);
  const [newPath, setNewPath] = useState("");
  const [checkOutput, setCheckOutput] = useState("");
  const gutter = useRef<HTMLPreElement>(null);
  const selected = project.files.find((file) => file.path === selectedPath) ?? project.files[0];
  const filtered = useMemo(() => project.files.filter((file) => file.path.toLowerCase().includes(query.toLowerCase()) || file.content.toLowerCase().includes(query.toLowerCase())), [project.files, query]);
  const dirty = selected ? draft !== selected.content : false;

  // Reset the draft when a different file (or a newer saved version) is
  // selected — render-phase adjustment per React docs instead of an effect.
  const draftKey = `${selected?.id ?? ""}:${selected?.updatedAt ?? ""}`;
  const [syncedDraftKey, setSyncedDraftKey] = useState(draftKey);
  if (draftKey !== syncedDraftKey) {
    setSyncedDraftKey(draftKey);
    setDraft(selected?.content ?? "");
    setError("");
    setNotice("");
  }

  const save = async () => {
    if (!selected || !dirty) return;
    setBusy("save"); setError(""); setNotice("");
    try {
      const result = await parseApiResponse<{ file: FileDTO }>(await apiFetch("/api/files", { method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify({ fileId: selected.id, content: draft, expectedUpdatedAt: selected.updatedAt }) }));
      onFileSaved(result.file);
      setNotice(`Saved ${result.file.path}`);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Save failed");
    } finally { setBusy(null); }
  };

  const create = async () => {
    if (!newPath.trim()) return;
    setBusy("create"); setError("");
    try {
      const result = await parseApiResponse<{ file: FileDTO; workspace: BootstrapDTO }>(await apiFetch("/api/files", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ projectId: project.id, path: newPath, content: "" }) }));
      onWorkspace(result.workspace);
      onSelect(result.file.path);
      setNewPath(""); setCreating(false); setNotice(`Created ${result.file.path}`);
    } catch (cause) { setError(cause instanceof Error ? cause.message : "Could not create file"); }
    finally { setBusy(null); }
  };

  const check = async (all = false) => {
    setBusy("check"); setError(""); setCheckOutput("");
    try {
      const result = await parseApiResponse<{ output: string }>(await apiFetch("/api/checks", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ projectId: project.id, paths: all ? undefined : selected ? [selected.path] : undefined }) }));
      setCheckOutput(result.output);
    } catch (cause) { setError(cause instanceof Error ? cause.message : "Checks failed"); }
    finally { setBusy(null); }
  };

  return (
    <div className="files-view">
      <aside className="file-browser">
        <div className="file-browser-head"><span>EXPLORER</span><button className="icon-button small-icon" onClick={() => setCreating((value) => !value)} aria-label="New file"><FilePlus2 size={16} /></button></div>
        <div className="file-search"><Search size={14} /><input value={query} onChange={(event) => setQuery(event.target.value)} placeholder="Find in project" aria-label="Find in project" />{query && <button onClick={() => setQuery("")} aria-label="Clear file search"><X size={13} /></button>}</div>
        {creating && <div className="new-file-form"><input autoFocus value={newPath} onChange={(event) => setNewPath(event.target.value)} onKeyDown={(event) => event.key === "Enter" && create()} placeholder="src/new-file.ts" aria-label="New file path" /><button onClick={create} disabled={busy === "create"} aria-label="Create file">{busy === "create" ? <LoaderCircle className="spin" size={14} /> : <Check size={14} />}</button></div>}
        <div className="project-root"><Folder size={14} /><strong>{project.slug}</strong><span>{project.files.length}</span></div>
        <div className="file-list">{filtered.map((file) => {
          const parts = file.path.split("/");
          return <button key={file.id} className={selected?.id === file.id ? "active" : ""} onClick={() => onSelect(file.path)}><FileCode2 size={14} /><span><strong>{parts.at(-1)}</strong>{parts.length > 1 && <small>{parts.slice(0, -1).join("/")}/</small>}</span>{selected?.id === file.id && <ChevronRight size={13} />}</button>;
        })}{!filtered.length && <p className="no-files">No file content matches “{query}”.</p>}</div>
        <button className="check-project-button" onClick={() => check(true)} disabled={busy !== null}>{busy === "check" ? <LoaderCircle className="spin" size={14} /> : <Play size={14} />} Check whole project</button>
      </aside>
      <section className="editor-panel">
        {selected ? <>
          <header className="editor-header"><div><span className="editor-file-icon"><File size={16} /></span><span><strong>{selected.path}</strong><small>{languageFor(selected.path)} · {selected.content.split("\n").length} lines · {selected.content.length} chars</small></span>{dirty && <i title="Unsaved changes" />}</div><div><button className="editor-action" onClick={() => check(false)} disabled={busy !== null}>{busy === "check" ? <LoaderCircle className="spin" size={14} /> : <Play size={14} />}<span>Check</span></button><button className="editor-action primary" onClick={save} disabled={!dirty || busy !== null}>{busy === "save" ? <LoaderCircle className="spin" size={14} /> : <Save size={14} />}<span>Save</span></button></div></header>
          <div className="editor-path"><span>{project.rootPath}</span><span>/</span><strong>{selected.path}</strong>{dirty && <button onClick={() => setDraft(selected.content)}><RotateCcw size={12} /> Revert</button>}</div>
          <div className="code-editor">
            <pre ref={gutter} className="line-gutter" aria-hidden="true">{draft.split("\n").map((_, index) => `${index + 1}\n`).join("")}</pre>
            <pre className="code-highlight" aria-hidden="true" dangerouslySetInnerHTML={{ __html: highlightCode(draft, languageFor(selected.path)) + "\n" }} />
            <textarea aria-label={`Editing ${selected.path}`} value={draft} onChange={(event) => setDraft(event.target.value)} onScroll={(event) => { if (gutter.current) gutter.current.scrollTop = event.currentTarget.scrollTop; }} onKeyDown={(event) => {
              if ((event.ctrlKey || event.metaKey) && event.key === "s") { event.preventDefault(); save(); }
              if (event.key === "Tab") {
                event.preventDefault();
                const target = event.currentTarget;
                const start = target.selectionStart; const end = target.selectionEnd;
                setDraft(`${draft.slice(0, start)}  ${draft.slice(end)}`);
                requestAnimationFrame(() => { target.selectionStart = target.selectionEnd = start + 2; });
              }
            }} spellCheck={false} />
          </div>
          <footer className="editor-status"><span>UTF-8</span><span>SPACES: 2</span><span>{languageFor(selected.path)}</span><span className={dirty ? "dirty" : ""}>{dirty ? "UNSAVED" : "SYNCED"}</span></footer>
        </> : <div className="no-selection"><FileCode2 size={30} /><h3>No file selected</h3><p>Create a file or choose one from the project explorer.</p></div>}
        {(error || notice || checkOutput) && <div className={`editor-result ${error ? "error" : ""}`}><div>{error ? <CircleAlert size={16} /> : <Check size={16} />}<strong>{error || notice || "Deterministic check output"}</strong></div>{error && selected && <button onClick={() => { setDraft(selected.content); setError(""); }}>Reload saved version</button>}{checkOutput && <pre>{checkOutput}</pre>}<button className="result-close" onClick={() => { setError(""); setNotice(""); setCheckOutput(""); }} aria-label="Close result"><X size={14} /></button></div>}
      </section>
    </div>
  );
}
