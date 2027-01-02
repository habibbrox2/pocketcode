/**
 * Sandpack preview helpers (pure; unit-tested).
 *
 * Detects whether a PocketCode project is a previewable web app and which
 * Sandpack template fits, then maps project files into Sandpack's file
 * format. The actual bundling runs in the CodeSandbox Sandpack iframe
 * runtime (client-side; see components/preview-panel.tsx) — no server or
 * cross-origin-isolation headers required, unlike WebContainers.
 */

export type PreviewFile = { path: string; content: string };

export type PreviewTemplate = "vanilla" | "vanilla-ts" | "react" | "react-ts";

const MAX_PREVIEW_FILES = 100;
const MAX_FILE_CHARS = 200_000;

function parsePackageJson(files: PreviewFile[]): Record<string, unknown> | null {
  const manifest = files.find((file) => file.path.replace(/^\.\//, "") === "package.json");
  if (!manifest) return null;
  try {
    const parsed: unknown = JSON.parse(manifest.content);
    return parsed !== null && typeof parsed === "object" && !Array.isArray(parsed) ? (parsed as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

function recordOf(value: unknown): Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : {};
}

export function detectPreviewTemplate(files: PreviewFile[]): PreviewTemplate | null {
  if (!files.length) return null;
  const manifest = parsePackageJson(files);
  const deps = { ...recordOf(manifest?.dependencies), ...recordOf(manifest?.devDependencies) };
  const hasTypeScript = files.some((file) => /\.(ts|tsx)$/.test(file.path) || file.path.endsWith("tsconfig.json"));
  const hasReact = typeof deps.react === "string";

  const entry = detectPreviewEntry(files);
  if (hasReact || (entry && entry !== "/index.html")) {
    return hasTypeScript ? "react-ts" : "react";
  }
  if (entry === "/index.html") {
    return hasTypeScript ? "vanilla-ts" : "vanilla";
  }
  return null;
}

const REACT_ENTRY_CANDIDATES = [
  "/src/index.tsx", "/src/index.ts", "/src/index.jsx", "/src/index.js",
  "/src/main.tsx", "/src/main.ts", "/src/main.jsx", "/src/main.js",
  "/index.tsx", "/index.ts", "/index.jsx", "/index.js",
];

/**
 * The entry file Sandpack should boot, as a Sandpack path ("/src/index.js").
 * React templates use the first matching src/index.* / src/main.*; a root
 * index.html means a static/vanilla preview.
 */
export function detectPreviewEntry(files: PreviewFile[]): string | null {
  const paths = new Set(files.map((file) => {
    const clean = file.path.replace(/^\.\//, "");
    return clean.startsWith("/") ? clean : `/${clean}`;
  }));
  for (const candidate of REACT_ENTRY_CANDIDATES) {
    if (paths.has(candidate)) return candidate;
  }
  return paths.has("/index.html") ? "/index.html" : null;
}

export type SandpackFileMap = Record<string, { code: string }>;

/**
 * Map project files to Sandpack's `{ "/path": { code } }` format.
 * Skips binaries (via `skip`), `node_modules`, and oversized files;
 * caps the total file count to keep the bundler payload sane.
 */
export function buildSandpackFiles(
  files: PreviewFile[],
  skip?: (file: PreviewFile) => boolean,
): SandpackFileMap {
  const map: SandpackFileMap = {};
  let count = 0;
  for (const file of files) {
    if (count >= MAX_PREVIEW_FILES) break;
    const cleanPath = file.path.replace(/^\.\//, "");
    if (!cleanPath || cleanPath.includes("node_modules/")) continue;
    if (skip?.(file)) continue;
    if (file.content.length > MAX_FILE_CHARS) continue;
    map[cleanPath.startsWith("/") ? cleanPath : `/${cleanPath}`] = { code: file.content };
    count += 1;
  }
  return map;
}
