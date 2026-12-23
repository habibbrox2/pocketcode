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
  return fetch(apiUrl(path), init);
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

export async function testServerConnection(value: string): Promise<string> {
  const base = normalizeApiBase(value);
  if (!base) throw new Error("Enter your Pocket Code server URL.");
  let response: Response;
  try {
    response = await fetch(`${base}/api/health`, {
      headers: { accept: "application/json" },
      cache: "no-store",
    });
  } catch {
    throw new Error(`Could not reach ${base}. Check the URL, network connection, and HTTPS certificate.`);
  }
  const body = await readJsonBody<{ ok?: boolean; error?: string }>(response);
  if (!response.ok || body?.ok !== true) {
    throw new Error(
      body?.error ??
        "The server responded, but its health check failed. Check that PostgreSQL is running for that backend.",
    );
  }
  return base;
}
