/**
 * Outbound URL policy shared by provider calls, connector RPC/OAuth, and web tools.
 *
 * The default policy is intentionally strict: only credential-free public
 * HTTP(S) URLs are reachable from the backend. That prevents a PocketCode
 * deployment from being used as an SSRF oracle against loopback services,
 * RFC1918 networks, cloud metadata endpoints, or single-label intranet hosts.
 *
 * Self-hosted deployments that deliberately point at a provider/MCP server on
 * the backend host or LAN can opt in with ALLOW_PRIVATE_OUTBOUND_URLS=1 (or a
 * narrower ALLOW_PRIVATE_PROVIDER_URLS / ALLOW_PRIVATE_CONNECTOR_URLS flag).
 * Never enable those flags on a multi-tenant or internet-facing deployment
 * unless the API token is also set and trusted.
 */

const BLOCKED_HOST_SUFFIXES = ["local", "internal", "intranet", "lan", "corp", "home.arpa", "private", "test"] as const;

export type OutboundUrlOptions = {
  allowPrivate?: boolean;
  allowQuery?: boolean;
  allowHash?: boolean;
  label?: string;
};

function parseIpv4(hostname: string): number[] | null {
  const parts = hostname.split(".");
  if (parts.length !== 4) return null;
  const values = parts.map((part) => (/^(0|[1-9]\d*)$/.test(part) ? Number(part) : Number.NaN));
  if (!values.every((value) => Number.isInteger(value) && value >= 0 && value <= 255)) return null;
  return values;
}

function isPrivateIpv4(hostname: string): boolean {
  const parts = parseIpv4(hostname);
  if (!parts) return false;
  const [a, b] = parts;
  return (
    a === 0 ||
    a === 10 ||
    a === 127 ||
    (a === 169 && b === 254) ||
    (a === 172 && b >= 16 && b <= 31) ||
    (a === 192 && b === 168) ||
    (a === 100 && b >= 64 && b <= 127) ||
    a >= 224
  );
}

function normalizeHostname(rawHostname: string): string {
  return rawHostname.trim().toLowerCase().replace(/^\[|\]$/g, "");
}

export function isPrivateOrLocalHost(rawHostname: string): boolean {
  const hostname = normalizeHostname(rawHostname);
  if (!hostname) return true;
  if (hostname === "::" || hostname === "::1") return true;
  if (hostname.startsWith("::ffff:")) {
    const mapped = hostname.slice("::ffff:".length);
    return isPrivateIpv4(mapped) || isPrivateOrLocalHost(mapped);
  }
  if (hostname.includes(":")) {
    // IPv6 literal: unique-local fc00::/7 and link-local fe80::/10. The
    // unspecified/loopback addresses are handled above; other IPv6 literals
    // are treated as public unless they fall in those ranges.
    return /^f[cd][0-9a-f]{2}:/.test(hostname) || /^fe[89ab][0-9a-f]:/.test(hostname);
  }
  if (isPrivateIpv4(hostname)) return true;
  if (hostname === "localhost" || hostname.endsWith(".localhost")) return true;
  if (BLOCKED_HOST_SUFFIXES.some((suffix) => hostname === suffix || hostname.endsWith(`.${suffix}`))) return true;
  // A single-label host can only be resolved through a local search domain.
  return !hostname.includes(".");
}

export function privateOutboundAllowed(kind: "provider" | "connector" | "generic" = "generic"): boolean {
  if (process.env.ALLOW_PRIVATE_OUTBOUND_URLS === "1") return true;
  if (kind === "provider") return process.env.ALLOW_PRIVATE_PROVIDER_URLS === "1";
  if (kind === "connector") return process.env.ALLOW_PRIVATE_CONNECTOR_URLS === "1";
  return false;
}

export function assertOutboundUrl(value: string | URL, options: OutboundUrlOptions = {}): URL {
  const label = options.label ?? "URL";
  let url: URL;
  try {
    url = value instanceof URL ? new URL(value.toString()) : new URL(value);
  } catch {
    throw new Error(`${label} must be an absolute HTTP or HTTPS URL.`);
  }
  if (!["http:", "https:"].includes(url.protocol)) {
    throw new Error(`${label} must use HTTP or HTTPS.`);
  }
  if (url.username || url.password) {
    throw new Error(`${label} must not contain embedded credentials.`);
  }
  if (options.allowQuery === false && url.search) {
    throw new Error(`${label} must not contain a query string.`);
  }
  if (options.allowHash === false && url.hash) {
    throw new Error(`${label} must not contain a fragment.`);
  }
  if (!options.allowPrivate && isPrivateOrLocalHost(url.hostname)) {
    const kindHint = options.label?.toLowerCase().includes("provider")
      ? " For a trusted local/self-hosted provider on the backend host or LAN, set ALLOW_PRIVATE_PROVIDER_URLS=1 on the backend."
      : options.label?.toLowerCase().includes("connector") || options.label?.toLowerCase().includes("mcp")
        ? " For a trusted local/self-hosted connector on the backend host or LAN, set ALLOW_PRIVATE_CONNECTOR_URLS=1 on the backend."
        : "";
    throw new Error(`${label} points to a private, loopback, or link-local host, which the backend refuses to contact by default.${kindHint}`);
  }
  return url;
}

/** Public-web policy used by the research tools: private hosts are never allowed. */
export function assertFetchableUrl(value: string | URL): URL {
  return assertOutboundUrl(value, { label: "URL" });
}

function stripCredentialHeaders(headers: HeadersInit | undefined): Headers {
  const next = new Headers(headers);
  next.delete("authorization");
  next.delete("x-api-key");
  next.delete("cookie");
  return next;
}

export type OutboundFetchOptions = OutboundUrlOptions & { maxRedirects?: number };

export type OutboundFetchResult = { response: Response; finalUrl: string };

/**
 * Fetch an already-trusted outbound URL while re-validating every redirect hop.
 * Credential headers are dropped when a redirect crosses origins. The URL is
 * passed to fetch as a string and caller headers are forwarded untouched on
 * the first hop, so call shapes stay transparent to callers and tests.
 */
export async function fetchOutboundDetailed(
  input: string | URL,
  init: RequestInit = {},
  options: OutboundFetchOptions = {},
): Promise<OutboundFetchResult> {
  const maxRedirects = options.maxRedirects ?? 5;
  let url = assertOutboundUrl(input, options);
  let method = (init.method ?? "GET").toUpperCase();
  let headers: HeadersInit | undefined = init.headers;
  let body = init.body;

  for (let hop = 0; hop <= maxRedirects; hop += 1) {
    const response = await fetch(url.toString(), {
      ...init,
      method,
      headers,
      body,
      redirect: "manual",
      cache: init.cache ?? "no-store",
    });
    if (response.status < 300 || response.status >= 400) {
      return { response, finalUrl: url.toString() };
    }

    const location = response.headers.get("location");
    if (!location) {
      throw new Error(`Remote server redirected (${response.status}) without a location header.`);
    }
    if (hop === maxRedirects) {
      throw new Error(`Too many redirects (limit ${maxRedirects}).`);
    }
    const nextUrl = assertOutboundUrl(new URL(location, url), options);
    const preserveMethod = response.status === 307 || response.status === 308;
    if (!preserveMethod && method !== "GET" && method !== "HEAD") {
      throw new Error(`Remote server returned a ${response.status} redirect for a ${method} request; refusing to follow it.`);
    }
    if (nextUrl.origin !== url.origin) {
      headers = stripCredentialHeaders(headers);
    }
    if (!preserveMethod) {
      method = "GET";
      body = undefined;
      const rewritten = new Headers(headers);
      rewritten.delete("content-type");
      rewritten.delete("content-length");
      headers = rewritten;
    }
    url = nextUrl;
  }
  throw new Error(`Too many redirects (limit ${maxRedirects}).`);
}

export async function fetchOutbound(
  input: string | URL,
  init: RequestInit = {},
  options: OutboundFetchOptions = {},
): Promise<Response> {
  const { response } = await fetchOutboundDetailed(input, init, options);
  return response;
}

/**
 * Combine a caller-owned AbortSignal (e.g. run cancellation) with a hard
 * timeout for one outbound call. Always call `cleanup()` when the call
 * settles so listeners and timers do not leak.
 */
export function signalWithTimeout(
  caller: AbortSignal | undefined,
  timeoutMs: number,
): { signal: AbortSignal; cleanup: () => void } {
  const controller = new AbortController();
  const onAbort = () => controller.abort(caller?.reason ?? new Error("Cancelled"));
  const timer = setTimeout(() => controller.abort(new Error("Request timed out")), timeoutMs);
  if (typeof timer.unref === "function") timer.unref();
  if (caller) {
    if (caller.aborted) onAbort();
    else caller.addEventListener("abort", onAbort, { once: true });
  }
  return {
    signal: controller.signal,
    cleanup: () => {
      clearTimeout(timer);
      caller?.removeEventListener("abort", onAbort);
    },
  };
}
