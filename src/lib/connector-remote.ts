import { createHash, randomBytes } from "node:crypto";
import { CONNECTOR_CATALOG, type DirectoryConnector } from "./connector-catalog";
import { assertOutboundUrl, fetchOutbound, privateOutboundAllowed } from "./url-security";

/**
 * Remote connector discovery + universal MCP OAuth.
 *
 * Discovery sources the official MCP Registry
 * (https://registry.modelcontextprotocol.io/v1/servers) and merges those
 * entries with the curated "official" catalog in connector-catalog.ts.
 *
 * OAuth implements the standard MCP authorization flow generically:
 *   1. Fetch the protected-resource metadata for the MCP endpoint
 *      (/.well-known/oauth-protected-resource), falling back to plain
 *      authorization-server discovery on the endpoint origin.
 *   2. Discover authorization/token endpoints (.well-known/openid-configuration
 *      or oauth-authorization-server).
 *   3. Dynamically register a public OAuth client (RFC 7591) when the server
 *      exposes a registration endpoint.
 *   4. PKCE (S256) authorization-code flow; the caller opens the
 *      authorization URL, then exchanges the returned code.
 */

const REGISTRY_BASE = "https://registry.modelcontextprotocol.io/v1/servers";
const CACHE_TTL_MS = 10 * 60_000;

type CachedCatalog = { at: number; items: DirectoryConnector[]; registryOk: boolean; registryError: string | null };
let cache: CachedCatalog | null = null;

function slugify(value: string): string {
  return value.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 80) || "connector";
}

function titleFromRegistryName(name: string): string {
  const last = name.split("/").filter(Boolean).at(-1) ?? name;
  return last.replace(/[-_]+/g, " ").replace(/\b\w/g, (c) => c.toUpperCase());
}

async function fetchJson(url: string, init?: RequestInit): Promise<Record<string, unknown>> {
  const validated = assertOutboundUrl(url, {
    allowPrivate: privateOutboundAllowed("connector"),
    label: "OAuth endpoint",
  });
  const response = await fetchOutbound(validated, {
    ...init,
    signal: AbortSignal.timeout(12_000),
    headers: { accept: "application/json", ...(init?.headers ?? {}) },
  }, {
    allowPrivate: privateOutboundAllowed("connector"),
    label: "OAuth endpoint",
  });
  if (!response.ok) throw new Error(`Request to ${url} failed with ${response.status}.`);
  const declared = Number(response.headers.get("content-length") ?? "");
  if (Number.isFinite(declared) && declared > 1_000_000) {
    throw new Error(`Request to ${url} returned an oversized response.`);
  }
  return (await response.json()) as Record<string, unknown>;
}

function validatedOAuthEndpoint(value: string): string {
  return assertOutboundUrl(value, {
    allowPrivate: privateOutboundAllowed("connector"),
    label: "OAuth endpoint",
  }).toString();
}

function asRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : {};
}

function asString(value: unknown): string | undefined {
  return typeof value === "string" && value.trim() ? value.trim() : undefined;
}

export async function fetchRegistryConnectors(): Promise<DirectoryConnector[]> {
  const data = await fetchJson(`${REGISTRY_BASE}?limit=100`);
  const rows = Array.isArray(data.servers) ? data.servers : [];
  return rows.flatMap((row) => {
    const entry = asRecord(row);
    const server = asRecord(entry.server ?? entry);
    const name = asString(server.name) ?? asString(entry.name);
    if (!name) return [];
    const remotes = Array.isArray(server.remotes) ? server.remotes.map(asRecord) : [];
    const remote = remotes.find((r) => asString(r.type) === "streamable-http") ?? remotes.find((r) => asString(r.url));
    const repository = asRecord(server.repository);
    return [{
      id: slugify(name),
      name: titleFromRegistryName(name),
      mark: titleFromRegistryName(name).split(" ").map((w) => w[0]).join("").slice(0, 2).toUpperCase() || "•",
      color: "#64748b",
      category: "Remote registry",
      description: asString(server.description) ?? "Remote MCP server from the official MCP Registry.",
      auth: "OAuth (discovered automatically) or a bearer token",
      docs: asString(server.websiteUrl) ?? asString(repository.url),
      interactive: true,
      oauthSupported: true,
      url: asString(remote?.url),
      source: "registry" as const,
    }];
  });
}

/**
 * Merged directory: curated official entries first (enriched with a matching
 * registry endpoint when the curated entry has none), then any remaining
 * remote registry entries.
 */
export async function getConnectorDirectory(forceRefresh = false): Promise<{ connectors: DirectoryConnector[]; registryOk: boolean; registryError: string | null; fetchedAt: string }> {
  if (!forceRefresh && cache && Date.now() - cache.at < CACHE_TTL_MS) {
    return { connectors: cache.items, registryOk: cache.registryOk, registryError: cache.registryError, fetchedAt: new Date(cache.at).toISOString() };
  }
  let remote: DirectoryConnector[] = [];
  let registryOk = true;
  let registryError: string | null = null;
  try {
    remote = await fetchRegistryConnectors();
  } catch (error) {
    registryOk = false;
    registryError = error instanceof Error ? error.message : "Could not reach the MCP Registry.";
  }
  const remoteByName = new Map(remote.map((item) => [item.name.toLowerCase(), item]));
  const remoteById = new Map(remote.map((item) => [item.id, item]));
  const official: DirectoryConnector[] = CONNECTOR_CATALOG.map((entry) => {
    const matched = remoteById.get(entry.id) ?? remoteByName.get(entry.name.toLowerCase());
    return {
      id: entry.id,
      name: entry.name,
      mark: entry.mark,
      color: entry.color,
      category: entry.category,
      description: entry.description,
      auth: entry.auth,
      docs: entry.docs,
      interactive: entry.interactive,
      oauthSupported: entry.oauthSupported,
      url: ("url" in entry ? entry.url : undefined) ?? matched?.url,
      source: "official" as const,
    };
  });
  const knownIds = new Set(official.map((item) => item.id));
  const knownUrls = new Set(official.map((item) => item.url).filter(Boolean));
  const extra = remote.filter((item) => !knownIds.has(item.id) && !(item.url && knownUrls.has(item.url)));
  const items = [...official, ...extra];
  cache = { at: Date.now(), items, registryOk, registryError };
  return { connectors: items, registryOk, registryError, fetchedAt: new Date(cache.at).toISOString() };
}

export const DEFAULT_OAUTH_REDIRECT_URI = "http://127.0.0.1:53682/oauth/callback";

type DiscoveredAuth = {
  issuer: string;
  authorizationEndpoint: string;
  tokenEndpoint: string;
  registrationEndpoint?: string;
  scopesSupported?: string[];
};

async function discoverAuthorizationServer(endpoint: string): Promise<DiscoveredAuth> {
  const origin = assertOutboundUrl(endpoint, {
    allowPrivate: privateOutboundAllowed("connector"),
    label: "MCP endpoint",
  }).origin;
  // 1) MCP protected-resource metadata names the authorization server.
  let issuer: string | undefined;
  let scopesSupported: string[] | undefined;
  try {
    const prm = await fetchJson(`${origin}/.well-known/oauth-protected-resource`);
    const servers = Array.isArray(prm.authorization_servers) ? prm.authorization_servers : [];
    issuer = asString(servers[0]);
    if (Array.isArray(prm.scopes_supported)) scopesSupported = prm.scopes_supported.filter((s): s is string => typeof s === "string");
  } catch { /* fall through to issuer = origin */ }
  issuer ??= origin;
  // 2) Authorization-server metadata (OIDC discovery preferred).
  const candidates = [`${issuer.replace(/\/$/, "")}/.well-known/openid-configuration`, `${issuer.replace(/\/$/, "")}/.well-known/oauth-authorization-server`];
  for (const url of candidates) {
    try {
      const meta = await fetchJson(url);
      const authorizationEndpoint = asString(meta.authorization_endpoint);
      const tokenEndpoint = asString(meta.token_endpoint);
      if (!authorizationEndpoint || !tokenEndpoint) continue;
      const registrationEndpoint = asString(meta.registration_endpoint);
      return {
        issuer,
        authorizationEndpoint: validatedOAuthEndpoint(authorizationEndpoint),
        tokenEndpoint: validatedOAuthEndpoint(tokenEndpoint),
        registrationEndpoint: registrationEndpoint ? validatedOAuthEndpoint(registrationEndpoint) : undefined,
        scopesSupported: scopesSupported ?? (Array.isArray(meta.scopes_supported) ? meta.scopes_supported.filter((s): s is string => typeof s === "string") : undefined),
      };
    } catch { /* try next candidate */ }
  }
  throw new Error("This endpoint does not publish OAuth discovery metadata (.well-known). Connect it with a bearer token instead (custom connector).");
}

async function registerClient(auth: DiscoveredAuth, redirectUri: string): Promise<string> {
  if (!auth.registrationEndpoint) throw new Error("This authorization server requires a pre-registered OAuth client. Connect with a bearer token instead (custom connector).");
  const response = await fetchOutbound(auth.registrationEndpoint, {
    method: "POST",
    signal: AbortSignal.timeout(12_000),
    headers: { "content-type": "application/json", accept: "application/json" },
    body: JSON.stringify({
      client_name: "PocketCode",
      redirect_uris: [redirectUri],
      grant_types: ["authorization_code", "refresh_token"],
      response_types: ["code"],
      token_endpoint_auth_method: "none",
    }),
  }, {
    allowPrivate: privateOutboundAllowed("connector"),
    label: "OAuth endpoint",
  });
  if (!response.ok) throw new Error(`OAuth client registration failed with ${response.status}.`);
  const body = asRecord(await response.json());
  const clientId = asString(body.client_id);
  if (!clientId) throw new Error("OAuth client registration did not return a client_id.");
  return clientId;
}

export function pkcePair(): { verifier: string; challenge: string } {
  const verifier = randomBytes(32).toString("base64url");
  const challenge = createHash("sha256").update(verifier).digest("base64url");
  return { verifier, challenge };
}

export async function startOAuth(input: { endpoint: string; redirectUri?: string; clientId?: string }) {
  const endpoint = validatedOAuthEndpoint(input.endpoint);
  const redirectUri = input.redirectUri?.trim() || DEFAULT_OAUTH_REDIRECT_URI;
  const redirect = new URL(redirectUri);
  if (!["http:", "https:"].includes(redirect.protocol)) {
    throw new Error("OAuth redirect URI must use HTTP or HTTPS.");
  }
  const auth = await discoverAuthorizationServer(endpoint);
  const clientId = input.clientId?.trim() || await registerClient(auth, redirectUri);
  const { verifier, challenge } = pkcePair();
  const state = randomBytes(16).toString("base64url");
  const url = new URL(auth.authorizationEndpoint);
  url.searchParams.set("client_id", clientId);
  url.searchParams.set("response_type", "code");
  url.searchParams.set("redirect_uri", redirectUri);
  url.searchParams.set("code_challenge", challenge);
  url.searchParams.set("code_challenge_method", "S256");
  url.searchParams.set("state", state);
  if (auth.scopesSupported?.length) url.searchParams.set("scope", auth.scopesSupported.join(" "));
  return { authorizationUrl: url.toString(), codeVerifier: verifier, state, clientId, tokenEndpoint: auth.tokenEndpoint, issuer: auth.issuer, redirectUri, endpoint };
}

export async function exchangeOAuthCode(input: { code: string; codeVerifier: string; clientId: string; tokenEndpoint: string; redirectUri?: string }): Promise<string> {
  const body = new URLSearchParams({
    grant_type: "authorization_code",
    code: input.code,
    code_verifier: input.codeVerifier,
    client_id: input.clientId,
    redirect_uri: input.redirectUri?.trim() || DEFAULT_OAUTH_REDIRECT_URI,
  });
  const response = await fetchOutbound(validatedOAuthEndpoint(input.tokenEndpoint), {
    method: "POST",
    signal: AbortSignal.timeout(15_000),
    headers: { "content-type": "application/x-www-form-urlencoded", accept: "application/json" },
    body,
  }, {
    allowPrivate: privateOutboundAllowed("connector"),
    label: "OAuth endpoint",
  });
  const data = asRecord(await response.json().catch(() => ({})));
  const accessToken = asString(data.access_token);
  if (!response.ok || !accessToken) throw new Error(asString(data.error_description) ?? asString(data.error) ?? `Token exchange failed with ${response.status}.`);
  return accessToken;
}
