"use client";

import { useMemo, useRef, useState } from "react";
import {
  Check,
  ChevronRight,
  CircleAlert,
  Download,
  File,
  FileAudio,
  FileCode2,
  FileImage,
  FilePlus2,
  FileText,
  Folder,
  LoaderCircle,
  Play,
  RotateCcw,
  Save,
  Eye,
  Search,
  X,
} from "lucide-react";
import type { BootstrapDTO, FileDTO, ProjectDTO } from "@/lib/types";
import { apiFetch, parseApiResponse } from "@/lib/api-client";
import { highlightCode } from "@/lib/syntax-highlight";
import { fuzzyFileSearch } from "@/lib/file-search";
import { detectPreviewTemplate, type PreviewFile } from "@/lib/preview-runtime";
import { PreviewPanel } from "./preview-panel";

function languageFor(path: string) {
  const extension = path.split(".").pop()?.toLowerCase();
  return ({ ts: "TypeScript", tsx: "TypeScript React", js: "JavaScript", json: "JSON", md: "Markdown", kt: "Kotlin", xml: "XML", css: "CSS", html: "HTML" } as Record<string, string>)[extension ?? ""] ?? "Plain text";
}

/** Binary project files (generated images/PDFs) are stored as base64: prefixed content. */
function isBinaryFile(file: FileDTO) {
  return file.content.startsWith("base64:");
}

function binaryMime(path: string) {
  const extension = path.split(".").pop()?.toLowerCase() ?? "";
  return ({ png: "image/png", jpg: "image/jpeg", jpeg: "image/jpeg", gif: "image/gif", webp: "image/webp", pdf: "application/pdf", mp3: "audio/mpeg", wav: "audio/wav", m4a: "audio/mp4", ogg: "audio/ogg", opus: "audio/ogg", mp4: "video/mp4", mov: "video/quicktime", webm: "video/webm" } as Record<string, string>)[extension] ?? "application/octet-stream";
}

function binaryLabel(path: string) {
  const mime = binaryMime(path);
  if (mime.startsWith("image/")) return "Image";
  if (mime === "application/pdf") return "PDF document";
  if (mime.startsWith("audio/")) return "Audio file";
  return "Binary file";
}

function binaryIcon(path: string) {
  const mime = binaryMime(path);
  if (mime.startsWith("image/")) return <FileImage size={14} />;
  if (mime === "application/pdf") return <FileText size={14} />;
  if (mime.startsWith("audio/")) return <FileAudio size={14} />;
  return <File size={14} />;
}

function downloadBinaryFile(file: FileDTO) {
  const binary = atob(file.content.slice("base64:".length));
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index += 1) bytes[index] = binary.charCodeAt(index);
  const url = URL.createObjectURL(new Blob([bytes], { type: binaryMime(file.path) }));
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = file.path.split("/").at(-1) ?? file.path;
  anchor.click();
  URL.revokeObjectURL(url);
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
  const [previewOpen, setPreviewOpen] = useState(false);
  const gutter = useRef<HTMLPreElement>(null);
  const selected = project.files.find((file) => file.path === selectedPath) ?? project.files[0];
  const filtered = useMemo(() => fuzzyFileSearch(project.files, query, (file) => (isBinaryFile(file) ? null : file.content)), [project.files, query]);
  const dirty = selected ? draft !== selected.content : false;
  const previewFiles = useMemo<PreviewFile[]>(
    () => project.files.filter((file) => !isBinaryFile(file)).map((file) => ({ path: file.path, content: file.content })),
    [project.files],
  );
  const previewTemplate = useMemo(() => detectPreviewTemplate(previewFiles), [previewFiles]);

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
          return <button key={file.id} className={selected?.id === file.id ? "active" : ""} onClick={() => onSelect(file.path)}>{isBinaryFile(file) ? binaryIcon(file.path) : <FileCode2 size={14} />}<span><strong>{parts.at(-1)}</strong>{parts.length > 1 && <small>{parts.slice(0, -1).join("/")}/</small>}</span>{selected?.id === file.id && <ChevronRight size={13} />}</button>;
        })}{!filtered.length && <p className="no-files">No file content matches “{query}”.</p>}</div>
        <button className="check-project-button" onClick={() => check(true)} disabled={busy !== null}>{busy === "check" ? <LoaderCircle className="spin" size={14} /> : <Play size={14} />} Check whole project</button>
      </aside>
      <section className="editor-panel">
        {selected ? <>
          <header className="editor-header"><div><span className="editor-file-icon"><File size={16} /></span><span><strong>{selected.path}</strong><small>{isBinaryFile(selected) ? `${binaryLabel(selected.path)} · ${(selected.content.length * 0.75 / 1024).toFixed(1)} KB` : `${languageFor(selected.path)} · ${selected.content.split("\n").length} lines · ${selected.content.length} chars`}</small></span>{dirty && <i title="Unsaved changes" />}</div><div>{isBinaryFile(selected) ? <button className="editor-action primary" onClick={() => downloadBinaryFile(selected)}><Download size={14} /><span>Download</span></button> : <>{previewTemplate && <button className="editor-action" onClick={() => setPreviewOpen((value) => !value)} aria-label="Toggle app preview"><Eye size={14} /><span>Preview</span></button>}<button className="editor-action" onClick={() => check(false)} disabled={busy !== null}>{busy === "check" ? <LoaderCircle className="spin" size={14} /> : <Play size={14} />}<span>Check</span></button><button className="editor-action primary" onClick={save} disabled={!dirty || busy !== null}>{busy === "save" ? <LoaderCircle className="spin" size={14} /> : <Save size={14} />}<span>Save</span></button></>}</div></header>
          <div className="editor-path"><span>{project.rootPath}</span><span>/</span><strong>{selected.path}</strong>{dirty && <button onClick={() => setDraft(selected.content)}><RotateCcw size={12} /> Revert</button>}</div>
          {isBinaryFile(selected) ? <div className="binary-preview">
            {binaryMime(selected.path).startsWith("image/") && <>
              {/* eslint-disable-next-line @next/next/no-img-element -- data-URL preview of a stored binary file; next/image optimization does not apply */}
              <img src={`data:${binaryMime(selected.path)};base64,${selected.content.slice("base64:".length)}`} alt={`Preview of ${selected.path}`} />
            </>}
            {binaryMime(selected.path) === "application/pdf" && <iframe title={`PDF preview of ${selected.path}`} src={`data:application/pdf;base64,${selected.content.slice("base64:".length)}`} />}
            {binaryMime(selected.path).startsWith("audio/") && <audio controls src={`data:${binaryMime(selected.path)};base64,${selected.content.slice("base64:".length)}`} aria-label={`Audio player for ${selected.path}`} />}
            {binaryMime(selected.path).startsWith("video/") && <video controls playsInline preload="metadata" src={`data:${binaryMime(selected.path)};base64,${selected.content.slice("base64:".length)}`} aria-label={`Video player for ${selected.path}`} />}
            <p>{binaryLabel(selected.path)} stored in the project as base64. Download it to open, share, or edit it in another app.</p>
            <button className="editor-action primary" onClick={() => downloadBinaryFile(selected)}><Download size={14} /><span>Download {selected.path.split("/").at(-1)}</span></button>
          </div> : <div className="code-editor">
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
          </div>}
          {previewOpen && previewTemplate && <PreviewPanel key={project.id} files={previewFiles} />}
          <footer className="editor-status"><span>{isBinaryFile(selected) ? "BINARY" : "UTF-8"}</span><span>{isBinaryFile(selected) ? "BASE64" : "SPACES: 2"}</span><span>{isBinaryFile(selected) ? binaryLabel(selected.path) : languageFor(selected.path)}</span><span className={dirty ? "dirty" : ""}>{dirty ? "UNSAVED" : "SYNCED"}</span></footer>
        </> : <div className="no-selection"><FileCode2 size={30} /><h3>No file selected</h3><p>Create a file or choose one from the project explorer.</p></div>}
        {(error || notice || checkOutput) && <div className={`editor-result ${error ? "error" : ""}`}><div>{error ? <CircleAlert size={16} /> : <Check size={16} />}<strong>{error || notice || "Deterministic check output"}</strong></div>{error && selected && <button onClick={() => { setDraft(selected.content); setError(""); }}>Reload saved version</button>}{checkOutput && <pre>{checkOutput}</pre>}<button className="result-close" onClick={() => { setError(""); setNotice(""); setCheckOutput(""); }} aria-label="Close result"><X size={14} /></button></div>}
      </section>
    </div>
  );
}
