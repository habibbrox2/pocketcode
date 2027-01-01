export function normalizeApiBase(value: string): string {
  const trimmed = value.trim();
  if (!trimmed) return "";
  const hasScheme = /^[a-z][a-z0-9+.-]*:\/\//i.test(trimmed);
  const candidate = hasScheme ? trimmed : `https://${trimmed}`;
  let parsed: URL;
  try {
    parsed = new URL(candidate);
  } catch {
    throw new Error("Enter a valid server URL, for example https://pocket.example.com");
  }
  if (parsed.protocol !== "https:" && parsed.protocol !== "http:") {
    throw new Error("Server URL must use HTTP or HTTPS.");
  }
  if (!parsed.hostname) {
    throw new Error("Enter a valid server URL, for example https://pocket.example.com");
  }
  const pathname = parsed.pathname.replace(/\/+$/, "");
  if (pathname && pathname !== "/workspace") {
    throw new Error("Enter only the server origin, for example https://pocket.example.com");
  }
  return parsed.origin;
}

let apiBase = (() => {
  try {
    return normalizeApiBase(process.env.NEXT_PUBLIC_API_BASE_URL ?? "");
  } catch {
    return "";
  }
})();

const API_TOKEN_STORAGE_KEY = "pocket-harness-api-token-v1";

let apiToken = ((): string => {
  const baked = (process.env.NEXT_PUBLIC_API_TOKEN ?? "").trim();
  if (baked) return baked;
  if (typeof window === "undefined") return "";
  try {
    return (window.localStorage.getItem(API_TOKEN_STORAGE_KEY) ?? "").trim();
  } catch {
    return "";
  }
})();

export function getApiToken(): string {
  return apiToken;
}

export function setApiToken(value: string): void {
  apiToken = value.trim();
  if (typeof window !== "undefined") {
    try {
      if (apiToken) window.localStorage.setItem(API_TOKEN_STORAGE_KEY, apiToken);
      else window.localStorage.removeItem(API_TOKEN_STORAGE_KEY);
    } catch {
      // Persistence is best-effort; the in-memory token still applies.
    }
  }
}

export function clearApiToken(): void {
  setApiToken("");
}

export function getApiBase(): string {
  return apiBase;
}

export function isLoopbackApiBase(value: string): boolean {
  return /^http:\/\/(127\.0\.0\.1|localhost)(:\d+)?$/i.test(value.trim().replace(/\/$/, ""));
}

export function isEmbeddedLocalOrigin(): boolean {
  if (typeof window === "undefined") return false;
  return window.location.hostname === "127.0.0.1" && (window.location.port === "4317" || window.location.port === "");
}

export function setApiBase(value: string): void {
  apiBase = normalizeApiBase(value);
}

export function apiUrl(path: string): string {
  if (!apiBase || !path.startsWith("/")) return path;
  return `${apiBase}${path}`;
}

export function apiFetch(path: string, init?: RequestInit): Promise<Response> {
  const token = apiToken.trim();
  if (!token) return fetch(apiUrl(path), init);
  const headers = new Headers(init?.headers);
  if (!headers.has("Authorization")) headers.set("Authorization", `Bearer ${token}`);
  return fetch(apiUrl(path), { ...init, headers });
}

/** Fetch an authenticated export/file response and save it as a download. */
export async function downloadApiFile(path: string, filename: string): Promise<void> {
  const response = await apiFetch(path);
  if (!response.ok) {
    const failure = await readJsonBody<{ error?: string }>(response).catch(() => null);
    throw new Error(failure?.error ?? `Download failed (${response.status}).`);
  }
  const blob = await response.blob();
  const url = URL.createObjectURL(blob);
  try {
    const anchor = document.createElement("a");
    anchor.href = url;
    anchor.download = filename;
    anchor.click();
  } finally {
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
  }
}

export async function readJsonBody<T = unknown>(response: Response): Promise<T> {
  const text = await response.text();
  if (!text.trim()) return {} as T;
  try {
    return JSON.parse(text) as T;
  } catch {
    if (text.trimStart().startsWith("<")) {
      throw new Error(
        "The server returned an HTML page instead of JSON. Check that the server URL points to the Pocket Code Next.js backend.",
      );
    }
    throw new Error(`The server returned invalid JSON (HTTP ${response.status}).`);
  }
}

export async function parseApiResponse<T = unknown>(response: Response): Promise<T> {
  const data = await readJsonBody<T>(response);
  if (!response.ok) {
    const record = typeof data === "object" && data !== null ? (data as { error?: unknown }) : null;
    const message = record && typeof record.error === "string" ? record.error : undefined;
    throw new Error(message ?? `Request failed (${response.status})`);
  }
  return data;
}

export async function testServerConnection(value: string, token?: string): Promise<string> {
  const base = normalizeApiBase(value);
  if (!base) throw new Error("Enter your Pocket Code server URL.");
  const effectiveToken = (token ?? apiToken).trim();
  const headers: Record<string, string> = { accept: "application/json" };
  if (effectiveToken) headers.authorization = `Bearer ${effectiveToken}`;
  let response: Response;
  try {
    response = await fetch(`${base}/api/health`, {
      headers,
      cache: "no-store",
    });
  } catch {
    throw new Error(`Could not reach ${base}. Check the URL, network connection, and HTTPS certificate.`);
  }
  const body = await readJsonBody<{ ok?: boolean; error?: string; authRequired?: boolean; authenticated?: boolean }>(response);
  if (!response.ok || body?.ok !== true) {
    throw new Error(
      body?.error ??
        "The server responded, but its health check failed. Check that PostgreSQL is running for that backend.",
    );
  }
  if (body.authRequired && body.authenticated === false) {
    throw new Error(
      effectiveToken
        ? "The server rejected this API token. Check API_AUTH_TOKEN on the backend and the token entered here."
        : "This server requires an API token. Enter the token configured as API_AUTH_TOKEN on the backend.",
    );
  }
  // Older backends do not report auth state on /api/health; verify an
  // authenticated route directly when the user supplied a token.
  if (effectiveToken && body.authRequired === undefined) {
    const check = await fetch(`${base}/api/preferences`, {
      headers,
      cache: "no-store",
    }).catch(() => null);
    if (!check || check.status === 401 || check.status === 503) {
      throw new Error("The server rejected this API token. Check API_AUTH_TOKEN on the backend and the token entered here.");
    }
  }
  return base;
}
