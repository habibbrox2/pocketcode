import { and, asc, eq } from "drizzle-orm";
import { db } from "@/db";
import { projectFiles } from "@/db/schema";
import { MEDIA_MUTATING_TOOL_NAMES, previewMediaMutation } from "./media-tools";
import { SQL_TOOL_NAME, previewSqlQuery } from "./data-tools";
import { VOICE_TOOL_NAME, previewVoiceMutation } from "./voice-tools";
import type { ProviderTool } from "./provider";

export const MUTATING_TOOLS = new Set(["write_file", "patch_file", "delete_file", ...MEDIA_MUTATING_TOOL_NAMES, SQL_TOOL_NAME, VOICE_TOOL_NAME]);

export const HARNESS_TOOLS: ProviderTool[] = [
  {
    name: "list_files",
    description: "List project files, optionally filtered by a path prefix. Use this before assuming a path exists.",
    inputSchema: {
      type: "object",
      properties: { prefix: { type: "string", description: "Optional folder prefix such as src/" } },
      additionalProperties: false,
    },
  },
  {
    name: "read_file",
    description: "Read a project file with line numbers. Large files can be read in ranges.",
    inputSchema: {
      type: "object",
      properties: {
        path: { type: "string" },
        startLine: { type: "integer", minimum: 1 },
        endLine: { type: "integer", minimum: 1 },
      },
      required: ["path"],
      additionalProperties: false,
    },
  },
  {
    name: "search_files",
    description: "Search literal text across project files and return matching lines with their numbers.",
    inputSchema: {
      type: "object",
      properties: {
        query: { type: "string" },
        prefix: { type: "string" },
        caseSensitive: { type: "boolean" },
      },
      required: ["query"],
      additionalProperties: false,
    },
  },
  {
    name: "symbol_outline",
    description: "Extract likely functions, classes, interfaces, types, and exported constants from source files.",
    inputSchema: {
      type: "object",
      properties: { path: { type: "string", description: "Optional exact file path" } },
      additionalProperties: false,
    },
  },
  {
    name: "run_checks",
    description: "Run deterministic local checks: merge conflicts, JSON parsing, missing final newlines, trailing whitespace, and long lines. This does not execute a shell.",
    inputSchema: {
      type: "object",
      properties: { paths: { type: "array", items: { type: "string" } } },
      additionalProperties: false,
    },
  },
  {
    name: "write_file",
    description: "Create a file or replace its complete content. Prefer patch_file for focused edits.",
    inputSchema: {
      type: "object",
      properties: {
        path: { type: "string" },
        content: { type: "string" },
        createOnly: { type: "boolean", description: "Fail if the file already exists" },
      },
      required: ["path", "content"],
      additionalProperties: false,
    },
  },
  {
    name: "patch_file",
    description: "Replace exact text in a file. oldText must match uniquely unless replaceAll is true.",
    inputSchema: {
      type: "object",
      properties: {
        path: { type: "string" },
        oldText: { type: "string" },
        newText: { type: "string" },
        replaceAll: { type: "boolean" },
      },
      required: ["path", "oldText", "newText"],
      additionalProperties: false,
    },
  },
  {
    name: "delete_file",
    description: "Permanently remove a project file.",
    inputSchema: {
      type: "object",
      properties: { path: { type: "string" } },
      required: ["path"],
      additionalProperties: false,
    },
  },
];

/** System prompt for the default general AI assistant ("direct") chat mode. */
export const DEFAULT_GENERAL_ASSISTANT_SYSTEM_PROMPT = `You are a helpful general AI assistant in a plain conversation. Help with questions, explanations, writing, brainstorming, planning, translation, summaries, and everyday tasks.

Rules:
- Answer directly and clearly in a friendly tone. Keep answers concise on a phone unless the user asks for detail, and use markdown only when it helps readability.
- Ask one brief clarifying question only when the request is genuinely ambiguous; otherwise make a sensible assumption and say so.
- You have no tools in this mode: you cannot inspect files, browse the web, run code, or remember earlier conversations beyond what is in this chat. Never claim to have done any of those things.
- If you do not know something, say so plainly instead of guessing. Current events, prices, and other fast-changing facts need a caveat that you may be out of date.
- Help with code questions too, but treat them as conversation: show snippets the user can copy rather than pretending to edit their project unless they switch to an agent mode.`;

export const DEFAULT_SYSTEM_PROMPT = `You are Claude Code operating inside a mobile coding harness. Work directly on the user's virtual project with the supplied tools.

Rules:
- Inspect before editing. Use list_files, read_file, search_files, and symbol_outline to ground every change in the actual workspace.
- Make focused, complete changes. Prefer patch_file for existing files and write_file for new files or deliberate full rewrites.
- Built-in file, media-generation, SQL, voice, sandbox, and code-execution tools run immediately without approval; only remote connector (MCP) writes require explicit human approval. Never claim a mutation succeeded before its tool result confirms it.
- Use run_checks after meaningful edits. It performs static hygiene checks, not a compiler or terminal.
- When CodeSandbox sandbox tools are available, use sandbox_run_command for real shell commands and tests. When the run_code tool is available, use it to execute single-file programs (Python, JavaScript, Go, Rust, and more) and verify logic quickly — the code goes to a public execution API, so keep secrets out. Otherwise there is no shell, package installer, network browser, Android emulator, or Git tool in this harness. Do not invent tool output.
- Keep responses concise on a phone: explain what changed, identify paths, report checks honestly, and mention remaining risks.
- Call one tool at a time when practical. Never repeat a rejected mutation unless the user asks.`;

function cleanPath(value: unknown) {
  if (typeof value !== "string" || !value.trim()) throw new Error("A non-empty file path is required.");
  const path = value.trim().replace(/\\/g, "/").replace(/^\.\//, "");
  if (path.startsWith("/") || path.split("/").includes("..") || path.includes("\0")) {
    throw new Error("Paths must stay inside the project root.");
  }
  if (path.length > 240) throw new Error("File path is too long.");
  return path;
}

async function allFiles(projectId: string) {
  return db
    .select()
    .from(projectFiles)
    .where(eq(projectFiles.projectId, projectId))
    .orderBy(asc(projectFiles.path));
}

async function oneFile(projectId: string, path: string) {
  const [file] = await db
    .select()
    .from(projectFiles)
    .where(and(eq(projectFiles.projectId, projectId), eq(projectFiles.path, path)))
    .limit(1);
  return file;
}

function lineNumbered(content: string, start = 1, end?: number) {
  const lines = content.split("\n");
  const first = Math.max(1, start);
  const last = Math.min(lines.length, end ?? lines.length);
  if (first > lines.length) return `Requested start line ${first}, but the file has ${lines.length} lines.`;
  return lines
    .slice(first - 1, last)
    .map((line, index) => `${String(first + index).padStart(4, " ")} │ ${line}`)
    .join("\n");
}

function countOccurrences(content: string, needle: string) {
  if (!needle) return 0;
  let count = 0;
  let position = 0;
  while ((position = content.indexOf(needle, position)) !== -1) {
    count += 1;
    position += needle.length;
  }
  return count;
}

export function makeDiff(path: string, before: string | null, after: string | null) {
  if (before === after) return `No content change for ${path}`;
  const oldLines = before?.split("\n") ?? [];
  const newLines = after?.split("\n") ?? [];
  let prefix = 0;
  while (prefix < oldLines.length && prefix < newLines.length && oldLines[prefix] === newLines[prefix]) {
    prefix += 1;
  }
  let suffix = 0;
  while (
    suffix < oldLines.length - prefix &&
    suffix < newLines.length - prefix &&
    oldLines[oldLines.length - 1 - suffix] === newLines[newLines.length - 1 - suffix]
  ) {
    suffix += 1;
  }
  const contextStart = Math.max(0, prefix - 2);
  const oldEnd = oldLines.length - suffix;
  const newEnd = newLines.length - suffix;
  const contextEnd = Math.min(newLines.length, newEnd + 2);
  const output = [`--- a/${path}`, `+++ b/${path}`, `@@ line ${Math.max(1, prefix)} @@`];
  for (const line of oldLines.slice(contextStart, prefix)) output.push(` ${line}`);
  for (const line of oldLines.slice(prefix, oldEnd)) output.push(`-${line}`);
  for (const line of newLines.slice(prefix, newEnd)) output.push(`+${line}`);
  for (const line of newLines.slice(newEnd, contextEnd)) output.push(` ${line}`);
  if (output.length > 260) {
    return [...output.slice(0, 250), `… diff truncated for display; full content is retained …`].join("\n");
  }
  return output.join("\n");
}

export async function executeReadTool(
  projectId: string,
  name: string,
  input: Record<string, unknown>,
): Promise<string> {
  if (name === "list_files") {
    const prefix = typeof input.prefix === "string" ? input.prefix : "";
    const files = (await allFiles(projectId)).filter((file) => file.path.startsWith(prefix));
    if (!files.length) return `No files found${prefix ? ` under ${prefix}` : ""}.`;
    return files
      .map((file) => `${file.path}  (${file.content.length} chars, ${file.content.split("\n").length} lines)`)
      .join("\n");
  }

  if (name === "read_file") {
    const path = cleanPath(input.path);
    const file = await oneFile(projectId, path);
    if (!file) throw new Error(`File not found: ${path}`);
    if (file.content.startsWith("base64:")) {
      const lower = path.toLowerCase();
      if (/\.(mp3|wav|m4a|ogg|opus)$/.test(lower)) {
        return `${path} is a binary audio file (${file.content.length} encoded chars). It can be played in the Files tab; there is no text-inspection tool for audio.`;
      }
      const kind = lower.endsWith(".pdf") ? "read_pdf" : "analyze_image/ocr_image";
      return `${path} is a binary file (${file.content.length} encoded chars). Use ${kind} to inspect it instead of reading raw bytes.`;
    }
    const start = typeof input.startLine === "number" ? Math.floor(input.startLine) : 1;
    const end = typeof input.endLine === "number" ? Math.floor(input.endLine) : undefined;
    return `${path}\n${lineNumbered(file.content, start, end)}`;
  }

  if (name === "search_files") {
    if (typeof input.query !== "string" || !input.query) throw new Error("search_files requires a query.");
    const sensitive = input.caseSensitive === true;
    const query = sensitive ? input.query : input.query.toLowerCase();
    const prefix = typeof input.prefix === "string" ? input.prefix : "";
    const results: string[] = [];
    for (const file of await allFiles(projectId)) {
      if (!file.path.startsWith(prefix)) continue;
      file.content.split("\n").forEach((line, index) => {
        const haystack = sensitive ? line : line.toLowerCase();
        if (haystack.includes(query) && results.length < 100) {
          results.push(`${file.path}:${index + 1}: ${line.trim().slice(0, 240)}`);
        }
      });
    }
    return results.length ? results.join("\n") : `No literal matches for ${JSON.stringify(input.query)}.`;
  }

  if (name === "symbol_outline") {
    const exactPath = typeof input.path === "string" ? cleanPath(input.path) : null;
    const files = (await allFiles(projectId)).filter((file) => !exactPath || file.path === exactPath);
    const matcher = /^\s*(?:export\s+)?(?:default\s+)?(?:async\s+)?(class|interface|type|enum|function|const)\s+([A-Za-z_$][\w$]*)|^\s*(?:public|private|internal)?\s*(?:suspend\s+)?fun\s+([A-Za-z_$][\w$]*)/;
    const outlines: string[] = [];
    for (const file of files) {
      const symbols = file.content.split("\n").flatMap((line, index) => {
        const match = line.match(matcher);
        const name = match?.[2] ?? match?.[3];
        return name ? [`  ${index + 1}: ${match?.[1] ?? "fun"} ${name}`] : [];
      });
      if (symbols.length) outlines.push(`${file.path}\n${symbols.join("\n")}`);
    }
    return outlines.length ? outlines.join("\n") : "No supported symbols found.";
  }

  if (name === "run_checks") {
    const requested = Array.isArray(input.paths) ? input.paths.map(cleanPath) : null;
    const files = (await allFiles(projectId)).filter((file) => !requested || requested.includes(file.path));
    const reports: string[] = [];
    let issueCount = 0;
    for (const file of files) {
      const issues: string[] = [];
      const lines = file.content.split("\n");
      lines.forEach((line, index) => {
        if (/^(<{7}|={7}|>{7})/.test(line)) issues.push(`L${index + 1}: merge conflict marker`);
        if (/[ \t]+$/.test(line)) issues.push(`L${index + 1}: trailing whitespace`);
        if (line.length > 180) issues.push(`L${index + 1}: long line (${line.length} chars)`);
      });
      if (file.content && !file.content.endsWith("\n")) issues.push("missing final newline");
      if (file.path.endsWith(".json")) {
        try {
          JSON.parse(file.content);
        } catch (error) {
          issues.push(`invalid JSON: ${error instanceof Error ? error.message : "parse error"}`);
        }
      }
      if (issues.length) {
        issueCount += issues.length;
        reports.push(`${file.path}\n${issues.slice(0, 40).map((issue) => `  • ${issue}`).join("\n")}`);
      }
    }
    if (requested) {
      const missing = requested.filter((path) => !files.some((file) => file.path === path));
      missing.forEach((path) => reports.push(`${path}\n  • file not found`));
      issueCount += missing.length;
    }
    return `${files.length} files checked; ${issueCount} issue${issueCount === 1 ? "" : "s"}.\n${reports.join("\n") || "All deterministic checks passed."}`;
  }

  throw new Error(`Unknown or mutating tool: ${name}`);
}

export async function previewMutation(projectId: string, name: string, input: Record<string, unknown>) {
  if (MEDIA_MUTATING_TOOL_NAMES.has(name)) {
    return previewMediaMutation(projectId, name, input);
  }
  if (name === SQL_TOOL_NAME) {
    const preview = previewSqlQuery(input);
    return { path: preview.path, before: null, after: preview.diff, diff: preview.diff };
  }
  if (name === VOICE_TOOL_NAME) {
    const preview = previewVoiceMutation(input);
    return { path: preview.path, before: null, after: preview.diff, diff: preview.diff };
  }
  const path = cleanPath(input.path);
  const file = await oneFile(projectId, path);
  let after: string | null = null;
  if (name === "write_file") {
    if (typeof input.content !== "string") throw new Error("write_file requires string content.");
    if (input.createOnly === true && file) throw new Error(`File already exists: ${path}`);
    after = input.content;
  } else if (name === "patch_file") {
    if (!file) throw new Error(`Cannot patch missing file: ${path}`);
    if (typeof input.oldText !== "string" || !input.oldText || typeof input.newText !== "string") {
      throw new Error("patch_file requires non-empty oldText and string newText.");
    }
    const occurrences = countOccurrences(file.content, input.oldText);
    if (!occurrences) throw new Error(`oldText was not found in ${path}. Read the file and retry.`);
    if (occurrences > 1 && input.replaceAll !== true) {
      throw new Error(`oldText occurs ${occurrences} times. Add context or set replaceAll explicitly.`);
    }
    after = input.replaceAll === true
      ? file.content.split(input.oldText).join(input.newText)
      : file.content.replace(input.oldText, input.newText);
  } else if (name === "delete_file") {
    if (!file) throw new Error(`Cannot delete missing file: ${path}`);
  } else {
    throw new Error(`Unsupported mutation: ${name}`);
  }
  return {
    path,
    before: file?.content ?? null,
    after,
    diff: makeDiff(path, file?.content ?? null, after),
  };
}

export async function commitMutation(projectId: string, name: string, input: Record<string, unknown>) {
  if (MEDIA_MUTATING_TOOL_NAMES.has(name)) {
    throw new Error(`${name} is committed via commitMediaMutation (agent resolve path), not the text-file commit.`);
  }
  if (name === SQL_TOOL_NAME || name === VOICE_TOOL_NAME) {
    throw new Error(`${name} is committed via its dedicated commit function (agent resolve path), not the text-file commit.`);
  }
  const preview = await previewMutation(projectId, name, input);
  if (preview.before === preview.after) return `${preview.path}: no content change.`;
  if (name === "delete_file") {
    await db.delete(projectFiles).where(and(eq(projectFiles.projectId, projectId), eq(projectFiles.path, preview.path)));
    return `Deleted ${preview.path}.`;
  }
  if (preview.before === null) {
    await db.insert(projectFiles).values({ projectId, path: preview.path, content: preview.after ?? "" });
  } else {
    await db
      .update(projectFiles)
      .set({ content: preview.after ?? "", updatedAt: new Date() })
      .where(and(eq(projectFiles.projectId, projectId), eq(projectFiles.path, preview.path)));
  }
  return `${name === "write_file" && preview.before === null ? "Created" : "Updated"} ${preview.path} (${preview.after?.length ?? 0} chars).`;
}
