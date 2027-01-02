/**
 * Piston remote code execution (https://emkc.org/api/v2/piston).
 *
 * A second build/run runtime next to CodeSandbox: instead of a full VM
 * with the project synced, Piston runs a single file in 50+ languages
 * (Python, JavaScript, TypeScript, Go, Rust, Java, C/C++, Bash, …) on the
 * free public instance — no API key. Every `run_code` call is
 * approval-gated in the agent (same flow as sandbox_run_command), and the
 * approval preview states clearly that the code is sent to emkc.org.
 *
 * Engine: engineer-man/piston (MIT, ★2.9k). Runtime versions are resolved
 * live from GET /runtimes (cached per process) with a static fallback map.
 */
import { fetchOutboundDetailed, signalWithTimeout } from "./url-security";
import type { ProviderTool } from "./provider";

export const PISTON_TOOL_NAME = "run_code";

const PISTON_BASE = "https://emkc.org/api/v2/piston";
const MAX_CODE_CHARS = 20_000;
const MAX_STDIN_CHARS = 4_000;
const MAX_OUTPUT_CHARS = 32_000;
const REQUEST_TIMEOUT_MS = 90_000;

export type RunCodeInput = {
  language: string;
  code: string;
  stdin: string;
};

const LANGUAGE_ALIASES: Record<string, string> = {
  python3: "python",
  py: "python",
  node: "javascript",
  nodejs: "javascript",
  js: "javascript",
  ts: "typescript",
  golang: "go",
  "c++": "c++",
  cpp: "c++",
  "c#": "csharp",
  csharp: "csharp",
  sh: "bash",
  shell: "bash",
  zsh: "bash",
  rs: "rust",
};

/** Fallback versions used only if the live /runtimes list is unreachable. */
const FALLBACK_RUNTIMES: Record<string, string> = {
  python: "3.10.0",
  javascript: "18.15.0",
  typescript: "5.0.3",
  go: "1.16.2",
  rust: "1.68.2",
  java: "15.0.2",
  c: "10.2.0",
  "c++": "10.2.0",
  bash: "5.2.0",
  ruby: "3.0.3",
  php: "8.2.3",
  csharp: "6.12.0",
};

export function normalizePistonLanguage(value: string): string {
  const lowered = value.trim().toLowerCase();
  return LANGUAGE_ALIASES[lowered] ?? lowered;
}

function stringField(input: Record<string, unknown>, key: string): string {
  const value = input[key];
  return typeof value === "string" ? value : "";
}

export function validateRunCodeInput(input: Record<string, unknown>): RunCodeInput {
  const language = normalizePistonLanguage(stringField(input, "language"));
  const code = stringField(input, "code");
  const stdin = stringField(input, "stdin");
  if (!language || language.length > 32) {
    throw new Error(`run_code requires a language (e.g. "python", "javascript", "go"). Supported examples: ${Object.keys(FALLBACK_RUNTIMES).join(", ")}.`);
  }
  if (!code.trim()) throw new Error("run_code requires non-empty code. Paste the complete program to run.");
  if (code.length > MAX_CODE_CHARS) throw new Error(`run_code code must be under ${MAX_CODE_CHARS} characters.`);
  if (stdin.length > MAX_STDIN_CHARS) throw new Error(`run_code stdin must be under ${MAX_STDIN_CHARS} characters.`);
  return { language, code, stdin };
}

export type PistonPayload = {
  language: string;
  version: string;
  files: Array<{ content: string }>;
  stdin: string;
};

export function buildPistonPayload(input: RunCodeInput, version: string): PistonPayload {
  return {
    language: input.language,
    version,
    files: [{ content: input.code }],
    stdin: input.stdin,
  };
}

function truncate(text: string, max: number): string {
  return text.length > max ? `${text.slice(0, max)}\n…(truncated)` : text;
}

/** Format a Piston `run` result object for the model. Pure; unit-tested. */
export function formatPistonRun(run: Record<string, unknown>, language: string, version: string): string {
  const stdout = typeof run.stdout === "string" ? run.stdout : "";
  const stderr = typeof run.stderr === "string" ? run.stderr : "";
  const output = typeof run.output === "string" ? run.output : "";
  const code = typeof run.code === "number" ? run.code : null;
  const signal = typeof run.signal === "string" && run.signal ? run.signal : null;

  const lines = [`${language} ${version} — exit code ${code ?? "unknown"}${signal ? ` · killed by signal ${signal}` : ""}`];
  const body = stdout || output;
  if (body) lines.push("", "stdout:", truncate(body.replace(/\n$/, ""), MAX_OUTPUT_CHARS));
  if (stderr && stderr !== output) lines.push("", "stderr:", truncate(stderr.replace(/\n$/, ""), MAX_OUTPUT_CHARS));
  if (!stdout && !stderr && !output) lines.push("", "(no output)");
  return lines.join("\n");
}

/** Approval-preview text (shown to the user before execution). */
export function runCodePreview(input: Record<string, unknown>): string {
  const { language, code, stdin } = validateRunCodeInput(input);
  const fence = LANGUAGE_ALIASES[language] === "c++" ? "cpp" : language;
  return [
    `Run code (${language}) on the free Piston API at emkc.org — the code leaves this device and runs on a public server. Don't run secrets.`,
    "",
    `\`\`\`${fence}`,
    truncate(code, 4000),
    "```",
    ...(stdin ? ["", `stdin: ${truncate(stdin, 500)}`] : []),
  ].join("\n");
}

export function pistonTool(): ProviderTool {
  return {
    name: PISTON_TOOL_NAME,
    description:
      "Run a single-file program on the free Piston code-execution API (emkc.org, no key): Python, JavaScript, TypeScript, Go, Rust, Java, C, C++, Bash, Ruby, PHP, and more. Requires user approval; the code is sent to the public Piston service, so never put secrets in it. Ephemeral: there is no project filesystem — paste the complete program in `code`, and use `stdin` for input data. Use write_file first for durable files, then pass their contents here to test logic. For shell commands against the whole project (npm install/test, multi-file builds), prefer sandbox_run_command when available.",
    inputSchema: {
      type: "object",
      properties: {
        language: { type: "string", description: "Language name, e.g. python, javascript, typescript, go, rust, java, c++, bash." },
        code: { type: "string", description: "Complete program source to execute." },
        stdin: { type: "string", description: "Optional standard input text." },
      },
      required: ["language", "code"],
      additionalProperties: false,
    },
  };
}

type PistonRuntimeInfo = { language: string; version: string; aliases?: string[] };

let runtimesCache: Promise<PistonRuntimeInfo[]> | null = null;

function asRecord(value: unknown): Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : {};
}

function asArray(value: unknown): unknown[] {
  return Array.isArray(value) ? value : [];
}

async function fetchPistonJson(path: string, options: { method?: string; body?: string; signal?: AbortSignal } = {}): Promise<unknown> {
  const { signal, cleanup } = signalWithTimeout(options.signal, REQUEST_TIMEOUT_MS);
  try {
    const { response } = await fetchOutboundDetailed(`${PISTON_BASE}${path}`, {
      method: options.method ?? "GET",
      headers: {
        accept: "application/json",
        "content-type": "application/json",
        "user-agent": "PocketHarness/1.0 (user-enabled code execution tool)",
      },
      ...(options.body ? { body: options.body } : {}),
      signal,
      cache: "no-store",
    }, { maxRedirects: 3 });
    const text = await response.text();
    if (!response.ok) throw new Error(`Piston returned ${response.status} for ${path}. ${text.slice(0, 200)}`.trim());
    try {
      return JSON.parse(text) as unknown;
    } catch {
      throw new Error("Piston returned an unreadable response.");
    }
  } finally {
    cleanup();
  }
}

async function loadRuntimes(signal?: AbortSignal): Promise<PistonRuntimeInfo[]> {
  if (!runtimesCache) {
    runtimesCache = (async () => {
      const data = asArray(await fetchPistonJson("/runtimes", { signal }));
      return data.map(asRecord).filter((r) => typeof r.language === "string" && typeof r.version === "string")
        .map((r) => ({
          language: r.language as string,
          version: r.version as string,
          aliases: asArray(r.aliases).filter((a): a is string => typeof a === "string"),
        }));
    })().catch(() => {
      runtimesCache = null;
      return [] as PistonRuntimeInfo[];
    });
  }
  return runtimesCache;
}

/** Resolve a language to a concrete Piston runtime (live list, then fallback map). */
export async function resolvePistonRuntime(language: string, signal?: AbortSignal): Promise<{ language: string; version: string }> {
  const normalized = normalizePistonLanguage(language);
  const runtimes = await loadRuntimes(signal).catch(() => [] as PistonRuntimeInfo[]);
  const match = runtimes.find((r) => r.language === normalized || r.aliases?.includes(normalized));
  if (match) return { language: match.language, version: match.version };
  const fallback = FALLBACK_RUNTIMES[normalized];
  if (fallback) return { language: normalized, version: fallback };
  throw new Error(`run_code: unsupported language "${language}". Supported examples: ${Object.keys(FALLBACK_RUNTIMES).join(", ")} (plus more on the Piston API).`);
}

/** Execute validated code on Piston and return formatted output. */
export async function executePistonRun(input: Record<string, unknown>, signal?: AbortSignal): Promise<string> {
  const validated = validateRunCodeInput(input);
  const runtime = await resolvePistonRuntime(validated.language, signal);
  const data = asRecord(await fetchPistonJson("/execute", {
    method: "POST",
    body: JSON.stringify(buildPistonPayload(validated, runtime.version)),
    signal,
  }));
  if (typeof data.message === "string" && !data.run) {
    throw new Error(`Piston could not run ${runtime.language}: ${data.message}`);
  }
  return formatPistonRun(asRecord(data.run), runtime.language, runtime.version);
}
