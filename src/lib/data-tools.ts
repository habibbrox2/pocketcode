import { and, eq } from "drizzle-orm";
import { Pool } from "pg";
import { db } from "@/db";
import { projectFiles } from "@/db/schema";
import type { ProviderTool } from "./provider";

/**
 * Local data tools: a safe arithmetic calculator, CSV/JSON table analysis
 * over project files, and an approval-gated read-only SQL query against a
 * user-configured external Postgres database. No code execution happens
 * locally — the calculator is a purpose-built expression parser.
 */

export const DATA_TOOLS: ProviderTool[] = [
  {
    name: "calculator",
    description:
      "Evaluate an arithmetic expression safely (no code execution). Supports + - * / % ^ parentheses, constants pi/e/tau, and functions sqrt, abs, floor, ceil, round, min, max, pow, exp, ln, log (base 10), log2, sin, cos, tan (radians). Example: sqrt(144) + 2^10.",
    inputSchema: {
      type: "object",
      properties: { expression: { type: "string" } },
      required: ["expression"],
      additionalProperties: false,
    },
  },
  {
    name: "analyze_table",
    description:
      "Analyze a CSV or JSON (array of objects) project file: row/column counts, inferred column types, numeric statistics (min/max/sum/mean/median), distinct counts, and a preview of the first rows. Use this for spreadsheets/exports saved in the project.",
    inputSchema: {
      type: "object",
      properties: { path: { type: "string" } },
      required: ["path"],
      additionalProperties: false,
    },
  },
];

export const SQL_TOOLS: ProviderTool[] = [
  {
    name: "sql_query",
    description:
      "Run a single read-only SQL statement (SELECT or WITH ... SELECT) against the user-configured external Postgres database. Requires approval showing the exact SQL. Writes, DDL, multiple statements, and comments tricks are rejected. Results are capped at 200 rows.",
    inputSchema: {
      type: "object",
      properties: { sql: { type: "string" } },
      required: ["sql"],
      additionalProperties: false,
    },
  },
];

export const SQL_TOOL_NAME = "sql_query";

// ---------------------------------------------------------------------------
// Calculator: tokenizer + recursive-descent parser (no eval).
// ---------------------------------------------------------------------------

type CalcToken =
  | { type: "num"; value: number }
  | { type: "ident"; value: string }
  | { type: "op"; value: string }
  | { type: "lparen" | "rparen" | "comma" };

const CALC_CONSTANTS: Record<string, number> = { pi: Math.PI, e: Math.E, tau: Math.PI * 2 };
const CALC_FUNCTIONS: Record<string, { min: number; max: number; fn: (args: number[]) => number }> = {
  sqrt: { min: 1, max: 1, fn: ([x]) => Math.sqrt(x) },
  abs: { min: 1, max: 1, fn: ([x]) => Math.abs(x) },
  floor: { min: 1, max: 1, fn: ([x]) => Math.floor(x) },
  ceil: { min: 1, max: 1, fn: ([x]) => Math.ceil(x) },
  round: { min: 1, max: 2, fn: ([x, d]) => (d === undefined ? Math.round(x) : Number(x.toFixed(Math.trunc(d)))) },
  min: { min: 1, max: 32, fn: (args) => Math.min(...args) },
  max: { min: 1, max: 32, fn: (args) => Math.max(...args) },
  pow: { min: 2, max: 2, fn: ([x, y]) => x ** y },
  exp: { min: 1, max: 1, fn: ([x]) => Math.exp(x) },
  ln: { min: 1, max: 1, fn: ([x]) => Math.log(x) },
  log: { min: 1, max: 1, fn: ([x]) => Math.log10(x) },
  log2: { min: 1, max: 1, fn: ([x]) => Math.log2(x) },
  sin: { min: 1, max: 1, fn: ([x]) => Math.sin(x) },
  cos: { min: 1, max: 1, fn: ([x]) => Math.cos(x) },
  tan: { min: 1, max: 1, fn: ([x]) => Math.tan(x) },
};

function tokenizeExpression(source: string): CalcToken[] {
  const tokens: CalcToken[] = [];
  let index = 0;
  while (index < source.length) {
    const ch = source[index];
    if (ch === " " || ch === "\t" || ch === "\n" || ch === "\r") { index += 1; continue; }
    if ((ch >= "0" && ch <= "9") || ch === ".") {
      const match = source.slice(index).match(/^(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?/);
      if (!match) throw new Error(`Invalid number at position ${index}.`);
      tokens.push({ type: "num", value: Number(match[0]) });
      index += match[0].length;
      continue;
    }
    if (/[A-Za-z_]/.test(ch)) {
      const match = source.slice(index).match(/^[A-Za-z_][A-Za-z0-9_]*/)!;
      tokens.push({ type: "ident", value: match[0].toLowerCase() });
      index += match[0].length;
      continue;
    }
    if (ch === "(") { tokens.push({ type: "lparen" }); index += 1; continue; }
    if (ch === ")") { tokens.push({ type: "rparen" }); index += 1; continue; }
    if (ch === ",") { tokens.push({ type: "comma" }); index += 1; continue; }
    if ("+-*/%^".includes(ch)) { tokens.push({ type: "op", value: ch }); index += 1; continue; }
    throw new Error(`Unexpected character "${ch}" at position ${index}.`);
  }
  return tokens;
}

/** Evaluate an arithmetic expression. Throws a human-readable Error on bad input. */
export function evaluateExpression(source: string): number {
  const tokens = tokenizeExpression(source);
  if (!tokens.length) throw new Error("Expression is empty.");
  let pos = 0;

  const peek = () => tokens[pos];
  const describe = (token: CalcToken | undefined) =>
    token === undefined ? "end of expression" : token.type === "num" ? String(token.value) : token.type === "ident" || token.type === "op" ? `"${token.value}"` : `"${token.type === "lparen" ? "(" : token.type === "rparen" ? ")" : ","}"`;

  function parseExpression(depth: number): number {
    let left = parseTerm(depth);
    for (;;) {
      const token = peek();
      if (token?.type !== "op" || (token.value !== "+" && token.value !== "-")) return left;
      pos += 1;
      const right = parseTerm(depth);
      left = token.value === "+" ? left + right : left - right;
    }
  }

  function parseTerm(depth: number): number {
    let left = parsePower(depth);
    for (;;) {
      const token = peek();
      if (token?.type !== "op" || !["*", "/", "%"].includes(token.value)) return left;
      pos += 1;
      const right = parsePower(depth);
      if (token.value === "*") left *= right;
      else if (token.value === "/") {
        if (right === 0) throw new Error("Division by zero.");
        left /= right;
      } else {
        if (right === 0) throw new Error("Modulo by zero.");
        left %= right;
      }
    }
  }

  function parsePower(depth: number): number {
    const base = parseUnary(depth);
    const token = peek();
    if (token?.type === "op" && token.value === "^") {
      pos += 1;
      return base ** parsePower(depth);
    }
    return base;
  }

  function parseUnary(depth: number): number {
    if (depth > 60) throw new Error("Expression is nested too deeply.");
    const token = peek();
    if (token?.type === "op" && token.value === "-") { pos += 1; return -parseUnary(depth + 1); }
    if (token?.type === "op" && token.value === "+") { pos += 1; return parseUnary(depth + 1); }
    return parsePrimary(depth);
  }

  function parsePrimary(depth: number): number {
    const token = peek();
    if (!token) throw new Error("Unexpected end of expression.");
    if (token.type === "num") { pos += 1; return token.value; }
    if (token.type === "lparen") {
      pos += 1;
      const value = parseExpression(depth + 1);
      if (peek()?.type !== "rparen") throw new Error(`Expected ")" but found ${describe(peek())}.`);
      pos += 1;
      return value;
    }
    if (token.type === "ident") {
      const name = token.value;
      pos += 1;
      if (peek()?.type === "lparen") {
        const fn = CALC_FUNCTIONS[name];
        if (!fn) throw new Error(`Unknown function "${name}".`);
        pos += 1;
        const args: number[] = [];
        if (peek()?.type !== "rparen") {
          for (;;) {
            args.push(parseExpression(depth + 1));
            if (peek()?.type !== "comma") break;
            pos += 1;
          }
        }
        if (peek()?.type !== "rparen") throw new Error(`Expected ")" after ${name} arguments but found ${describe(peek())}.`);
        pos += 1;
        if (args.length < fn.min || args.length > fn.max) {
          throw new Error(`${name} expects ${fn.min === fn.max ? fn.min : `${fn.min}-${fn.max}`} argument(s), got ${args.length}.`);
        }
        return fn.fn(args);
      }
      const constant = CALC_CONSTANTS[name];
      if (constant !== undefined) return constant;
      throw new Error(`Unknown name "${name}". Constants: pi, e, tau.`);
    }
    throw new Error(`Unexpected ${describe(token)}.`);
  }

  const result = parseExpression(0);
  if (pos < tokens.length) throw new Error(`Unexpected ${describe(peek())} after the expression.`);
  if (!Number.isFinite(result)) throw new Error("The expression does not produce a finite number.");
  return result;
}

export function formatCalculatorNumber(value: number): string {
  if (Number.isInteger(value) && Math.abs(value) < 1e21) return String(value);
  return String(Number(value.toPrecision(12)));
}

// ---------------------------------------------------------------------------
// CSV parsing + table summarization (pure helpers, unit-tested).
// ---------------------------------------------------------------------------

/** Minimal RFC-4180-style CSV parser: quoted fields, escaped quotes, CRLF. */
export function parseCsv(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = "";
  let inQuotes = false;
  let index = 0;
  const pushField = () => { row.push(field); field = ""; };
  const pushRow = () => { pushField(); rows.push(row); row = []; };
  while (index < text.length) {
    const ch = text[index];
    if (inQuotes) {
      if (ch === '"') {
        if (text[index + 1] === '"') { field += '"'; index += 2; continue; }
        inQuotes = false; index += 1; continue;
      }
      field += ch; index += 1; continue;
    }
    if (ch === '"' && field === "") { inQuotes = true; index += 1; continue; }
    if (ch === ",") { pushField(); index += 1; continue; }
    if (ch === "\r") { index += 1; continue; }
    if (ch === "\n") { pushRow(); index += 1; continue; }
    field += ch; index += 1;
  }
  if (inQuotes) throw new Error("CSV ends inside a quoted field.");
  if (field !== "" || row.length > 0) pushRow();
  return rows.filter((r) => !(r.length === 1 && r[0].trim() === ""));
}

function toNumberValue(value: unknown): number | null {
  if (typeof value === "number") return Number.isFinite(value) ? value : null;
  if (typeof value === "string") {
    const trimmed = value.trim().replace(/[$,]/g, "");
    if (!trimmed) return null;
    const num = Number(trimmed);
    return Number.isFinite(num) ? num : null;
  }
  return null;
}

/** Summarize rows (objects) into a compact, model-readable report. */
export function summarizeRows(rows: Array<Record<string, unknown>>, label: string): string {
  const columns: string[] = [];
  for (const row of rows) {
    for (const key of Object.keys(row)) if (!columns.includes(key)) columns.push(key);
    if (columns.length >= 40) break;
  }
  const lines: string[] = [`Table: ${label}`, `Rows: ${rows.length}`, `Columns: ${columns.join(", ") || "(none)"}`, "", "Column details:"];
  for (const column of columns.slice(0, 40)) {
    const values = rows.map((row) => row[column]).filter((v) => v !== undefined && v !== null && !(typeof v === "string" && v.trim() === ""));
    const numbers = values.map(toNumberValue).filter((v): v is number => v !== null);
    const distinct = new Set(values.map((v) => (typeof v === "object" ? JSON.stringify(v) : String(v)))).size;
    if (values.length > 0 && numbers.length >= Math.ceil(values.length * 0.7)) {
      const sorted = [...numbers].sort((a, b) => a - b);
      const sum = numbers.reduce((acc, n) => acc + n, 0);
      const median = sorted.length % 2 === 1 ? sorted[(sorted.length - 1) / 2] : (sorted[sorted.length / 2 - 1] + sorted[sorted.length / 2]) / 2;
      lines.push(`- ${column} (number): count=${numbers.length}, min=${formatCalculatorNumber(sorted[0])}, max=${formatCalculatorNumber(sorted[sorted.length - 1])}, sum=${formatCalculatorNumber(sum)}, mean=${formatCalculatorNumber(sum / numbers.length)}, median=${formatCalculatorNumber(median)}, distinct=${distinct}`);
    } else {
      const examples = [...new Set(values.slice(0, 50).map((v) => String(v)))].slice(0, 3);
      lines.push(`- ${column} (text): count=${values.length}, distinct=${distinct}${examples.length ? `, examples: ${examples.map((e) => JSON.stringify(e)).join(", ")}` : ""}`);
    }
  }
  lines.push("", `Preview (first ${Math.min(10, rows.length)} rows):`);
  for (const row of rows.slice(0, 10)) {
    const preview: Record<string, unknown> = {};
    for (const column of columns.slice(0, 40)) {
      const raw = row[column];
      preview[column] = typeof raw === "string" && raw.length > 80 ? `${raw.slice(0, 80)}…` : raw ?? null;
    }
    lines.push(JSON.stringify(preview));
  }
  return lines.join("\n").slice(0, 30_000);
}

function cleanDataPath(value: unknown): string {
  const path = typeof value === "string" ? value.trim().replace(/\\/g, "/").replace(/^\.\//, "") : "";
  if (!path || path.startsWith("/") || path.split("/").includes("..") || path.includes("\u0000")) {
    throw new Error("Paths must stay inside the project root.");
  }
  if (path.length > 240) throw new Error("File path is too long.");
  return path;
}

async function oneProjectFile(projectId: string, path: string) {
  const [file] = await db
    .select()
    .from(projectFiles)
    .where(and(eq(projectFiles.projectId, projectId), eq(projectFiles.path, path)))
    .limit(1);
  return file ?? null;
}

export async function executeDataReadTool(projectId: string, name: string, input: Record<string, unknown>): Promise<string> {
  if (name === "calculator") {
    const expression = typeof input.expression === "string" ? input.expression.trim() : "";
    if (!expression) throw new Error("calculator requires an expression.");
    if (expression.length > 500) throw new Error("Keep calculator expressions under 500 characters.");
    return `${expression} = ${formatCalculatorNumber(evaluateExpression(expression))}`;
  }
  if (name === "analyze_table") {
    const path = cleanDataPath(input.path);
    const file = await oneProjectFile(projectId, path);
    if (!file) throw new Error(`File not found: ${path}`);
    if (file.content.startsWith("base64:")) throw new Error(`${path} is a binary file; analyze_table reads CSV/JSON text files.`);
    if (file.content.length > 2_000_000) throw new Error(`${path} is too large for table analysis (over ~2M chars). Split it or aggregate it first.`);
    const trimmed = file.content.trim();
    const looksJson = path.toLowerCase().endsWith(".json") || trimmed.startsWith("[") || trimmed.startsWith("{");
    if (looksJson) {
      let parsed: unknown;
      try {
        parsed = JSON.parse(file.content);
      } catch {
        throw new Error(`${path} is not valid JSON.`);
      }
      if (!Array.isArray(parsed)) throw new Error(`${path} must contain a JSON array of objects for analyze_table.`);
      const rows = parsed.map((item) => (item !== null && typeof item === "object" && !Array.isArray(item) ? (item as Record<string, unknown>) : { value: item }));
      return summarizeRows(rows, path);
    }
    const grid = parseCsv(file.content);
    if (!grid.length) throw new Error(`${path} contains no CSV rows.`);
    const firstRowNumeric = grid[0].every((cell) => cell.trim() === "" || toNumberValue(cell) !== null);
    const header = firstRowNumeric ? grid[0].map((_, i) => `col${i + 1}`) : grid[0].map((cell, i) => cell.trim() || `col${i + 1}`);
    const dataRows = (firstRowNumeric ? grid : grid.slice(1)).map((cells) => {
      const record: Record<string, unknown> = {};
      header.forEach((key, i) => { record[key] = cells[i] ?? ""; });
      return record;
    });
    return summarizeRows(dataRows, path);
  }
  throw new Error(`Unknown data tool: ${name}`);
}

// ---------------------------------------------------------------------------
// Read-only SQL against a user-configured external Postgres database.
// ---------------------------------------------------------------------------

const SQL_FORBIDDEN_KEYWORDS = /\b(insert|update|delete|drop|alter|create|truncate|grant|revoke|copy|call|do|vacuum|attach|detach|replace|merge|into|pragma|analyze|reindex|cluster|listen|unlisten|notify|lock|set|show|explain|execute|prepare|set_config|pg_read_file|pg_ls_dir|pg_read_binary_file|dblink|lo_export|lo_import)\b/i;

/**
 * Validate that a statement is a single read-only SELECT. String literals,
 * quoted identifiers, and comments are stripped before keyword checks so
 * they cannot hide (or falsely trigger) dangerous words.
 */
export function validateReadOnlySql(sql: string): string {
  const trimmed = sql.trim();
  if (!trimmed) throw new Error("sql_query requires a SQL statement.");
  if (trimmed.length > 4000) throw new Error("Keep SQL statements under 4,000 characters.");
  const stripped = trimmed
    .replace(/'(?:[^']|'')*'/g, "''")
    .replace(/"(?:[^"]|"")*"/g, '""')
    .replace(/--[^\n]*/g, " ")
    .replace(/\/\*[\s\S]*?\*\//g, " ");
  const withoutTrailingSemi = stripped.trim().replace(/;+$/, "").trim();
  if (withoutTrailingSemi.includes(";")) throw new Error("Only a single SQL statement is allowed.");
  if (!/^(select|with)\b/i.test(withoutTrailingSemi)) {
    throw new Error("Only SELECT (or WITH ... SELECT) statements are allowed.");
  }
  if (!/\bselect\b/i.test(withoutTrailingSemi)) throw new Error("The statement must contain a SELECT query.");
  const forbidden = withoutTrailingSemi.match(SQL_FORBIDDEN_KEYWORDS);
  if (forbidden) throw new Error(`Keyword "${forbidden[0].toUpperCase()}" is not allowed in sql_query; only read-only SELECT queries run.`);
  return trimmed.replace(/;+\s*$/, "").trim();
}

/** Approval preview for sql_query (shows the exact SQL, no connection details). */
export function previewSqlQuery(input: Record<string, unknown>): { path: string; diff: string } {
  const sql = typeof input.sql === "string" ? input.sql : "";
  const validated = validateReadOnlySql(sql);
  return {
    path: "external-database",
    diff: `Read-only SQL query against the configured external database (requires approval):\n\n${validated}`,
  };
}

function resolveSqlConnectionString(preferenceValue = ""): string {
  return process.env.SQL_TOOLS_CONNECTION_STRING?.trim() || preferenceValue.trim();
}

export function isSqlConfigured(preferenceValue = ""): boolean {
  return Boolean(resolveSqlConnectionString(preferenceValue));
}

/** Execute an approved read-only query. Returns formatted rows (capped). */
export async function commitSqlQuery(input: Record<string, unknown>, preferenceConnectionString = ""): Promise<string> {
  const sql = validateReadOnlySql(typeof input.sql === "string" ? input.sql : "");
  const connectionString = resolveSqlConnectionString(preferenceConnectionString);
  if (!connectionString) throw new Error("SQL tools are not configured. Add a Postgres connection string in Capabilities settings (or set SQL_TOOLS_CONNECTION_STRING on the server).");
  const pool = new Pool({ connectionString, max: 1, query_timeout: 15_000 });
  try {
    const result = await pool.query(sql);
    const fields = result.fields.map((field) => field.name);
    const rows = result.rows as Array<Record<string, unknown>>;
    const shown = rows.slice(0, 200);
    const serialize = (value: unknown): unknown => {
      if (typeof value === "bigint") return value.toString();
      if (value instanceof Date) return value.toISOString();
      if (Buffer.isBuffer(value)) return `[${value.length} bytes]`;
      return value;
    };
    const body = shown.map((row) => JSON.stringify(Object.fromEntries(Object.entries(row).map(([k, v]) => [k, serialize(v)])))).join("\n");
    const header = `Columns: ${fields.join(", ") || "(none)"}\nRows: ${rows.length}${rows.length > shown.length ? ` (showing first ${shown.length})` : ""}`;
    return `${header}\n\n${body}`.slice(0, 30_000);
  } catch (error) {
    const message = error instanceof Error ? error.message : "SQL query failed.";
    throw new Error(`SQL query failed: ${message.slice(0, 400)}`);
  } finally {
    await pool.end().catch(() => undefined);
  }
}
