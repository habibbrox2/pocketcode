import type { ProviderTool } from "./provider";

export const WEB_TOOLS: ProviderTool[] = [
  {
    name: "web_search",
    description:
      "Search the public web using DuckDuckGo HTML results. Returns titles, URLs, and snippets. Falls back between DuckDuckGo endpoints and retries once when the shared service rate limits the server.",
    inputSchema: { type: "object", properties: { query: { type: "string" } }, required: ["query"], additionalProperties: false },
  },
  {
    name: "web_fetch",
    description:
      "Fetch a public HTTP(S) page and return cleaned, truncated text. Does not execute JavaScript, bypass authentication, or reach private, loopback, or link-local addresses.",
    inputSchema: { type: "object", properties: { url: { type: "string" } }, required: ["url"], additionalProperties: false },
  },
];

const MAX_REDIRECTS = 5;
const REQUEST_TIMEOUT_MS = 20_000;
const MAX_FETCH_CHARS = 60_000;
const SEARCH_ATTEMPTS = 2;
const SEARCH_RETRY_DELAY_MS = 400;

/** A non-2xx remote response; the status decides whether a retry is worthwhile. */
export class RemoteStatusError extends Error {
  readonly status: number;

  constructor(status: number, statusText = "") {
    super(`Remote server returned ${status}${statusText ? ` ${statusText}` : ""}.`);
    this.name = "RemoteStatusError";
    this.status = status;
  }
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** Hosts that can only resolve inside a private network or onto the host itself. */
const BLOCKED_HOST_SUFFIXES = ["localhost", "local", "internal", "intranet", "lan", "corp", "home.arpa", "private", "test"];

function isPrivateIPv4(host: string) {
  const parts = host.split(".");
  if (parts.length !== 4) return false;
  const [a, b] = parts.map(Number);
  if (![a, b, Number(parts[2]), Number(parts[3])].every((part) => Number.isInteger(part) && part >= 0 && part <= 255)) return false;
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

function isBlockedHostname(rawHostname: string): boolean {
  const hostname = rawHostname.trim().toLowerCase().replace(/^\[|\]$/g, "");
  if (!hostname) return true;
  if (hostname === "::" || hostname === "::1") return true;
  if (hostname.startsWith("::ffff:")) return isPrivateIPv4(hostname.slice("::ffff:".length)) || isBlockedHostname(hostname.slice("::ffff:".length));
  if (hostname.includes(":")) {
    // IPv6 literal: unique-local (fc00::/7) and link-local (fe80::/10) ranges.
    return /^f[cd][0-9a-f]{2}:/.test(hostname) || /^fe[89ab][0-9a-f]:/.test(hostname);
  }
  if (isPrivateIPv4(hostname)) return true;
  if (BLOCKED_HOST_SUFFIXES.some((suffix) => hostname === suffix || hostname.endsWith(`.${suffix}`))) return true;
  // A single-label host can only be resolved by a local search domain.
  return !hostname.includes(".");
}

/**
 * Reject URLs that are not plain, public HTTP(S) targets.
 * Applied to the requested URL and to every redirect hop.
 */
export function assertFetchableUrl(value: string | URL): URL {
  let url: URL;
  try {
    url = value instanceof URL ? new URL(value.toString()) : new URL(value);
  } catch {
    throw new Error("Only absolute HTTP(S) URLs are supported.");
  }
  if (!["http:", "https:"].includes(url.protocol)) throw new Error("Only credential-free HTTP(S) URLs are supported.");
  if (url.username || url.password) throw new Error("Only credential-free HTTP(S) URLs are supported.");
  if (isBlockedHostname(url.hostname)) {
    throw new Error("Private, loopback, and link-local hosts are not reachable from the web tools.");
  }
  return url;
}

function decode(value: string) {
  const named: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', "#39": "'", apos: "'", nbsp: " " };
  // Strip real markup first so entity-escaped text such as &lt;here&gt; survives as text.
  return value
    .replace(/<[^>]+>/g, "")
    .replace(/&(#[xX][0-9a-fA-F]+|#\d+|[a-zA-Z]+);/g, (match, key: string) => {
      if (named[key]) return named[key];
      if (key.startsWith("#x") || key.startsWith("#X")) {
        const code = Number.parseInt(key.slice(2), 16);
        return Number.isFinite(code) ? String.fromCodePoint(code) : match;
      }
      if (key.startsWith("#")) {
        const code = Number.parseInt(key.slice(1), 10);
        return Number.isFinite(code) ? String.fromCodePoint(code) : match;
      }
      return match;
    })
    .replace(/\s+/g, " ")
    .trim();
}

/** Follow redirects manually so every hop can be validated against private hosts. */
async function fetchRemote(input: URL | string) {
  let url = assertFetchableUrl(input);
  for (let hop = 0; hop <= MAX_REDIRECTS; hop += 1) {
    const response = await fetch(url, {
      headers: { "user-agent": "PocketHarness/1.0 (user-enabled research tool)", accept: "text/html,text/plain,application/json" },
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      redirect: "manual",
      cache: "no-store",
    });
    if (response.status >= 300 && response.status < 400) {
      const location = response.headers.get("location");
      if (!location) throw new Error(`Remote server redirected (${response.status}) without a location header.`);
      url = assertFetchableUrl(new URL(location, url));
      continue;
    }
    if (!response.ok) throw new RemoteStatusError(response.status, response.statusText);
    return {
      text: await response.text(),
      contentType: response.headers.get("content-type") ?? "",
      finalUrl: url.toString(),
    };
  }
  throw new Error(`Too many redirects (limit ${MAX_REDIRECTS}).`);
}

type SearchResult = { title: string; url: string; snippet: string };

function unwrapRedirect(target: string) {
  try {
    const parsed = new URL(target, "https://duckduckgo.com");
    const forwarded = parsed.searchParams.get("uddg");
    if (forwarded) return forwarded;
    return parsed.toString();
  } catch {
    return target;
  }
}

function parseHtmlResults(text: string): SearchResult[] {
  const blocks = text.split(/class="result results_links/).slice(1, 9);
  return blocks.flatMap((block) => {
    const link = block.match(/class="result__a"[^>]*href="([^"]+)"[^>]*>([\s\S]*?)<\/a>/)
      ?? block.match(/href="([^"]+)"[^>]*class="result__a"[^>]*>([\s\S]*?)<\/a>/);
    if (!link) return [];
    const snippet = block.match(/class="result__snippet"[^>]*>([\s\S]*?)<\/(?:a|div)>/)?.[1] ?? "";
    return [{ title: decode(link[2]), url: unwrapRedirect(decode(link[1])), snippet: decode(snippet) }];
  });
}

function parseLiteResults(text: string): SearchResult[] {
  const results: SearchResult[] = [];
  const snippets = Array.from(text.matchAll(/class=['"]result-snippet['"][^>]*>([\s\S]*?)<\/td>/gi)).map((match) => decode(match[1]));
  for (const anchor of text.matchAll(/<a\b([^>]*)>([\s\S]*?)<\/a>/gi)) {
    const attributes = anchor[1];
    if (!/class=['"]result-link['"]/i.test(attributes)) continue;
    const href = attributes.match(/href="([^"]*)"/i)?.[1] ?? attributes.match(/href='([^']*)'/i)?.[1];
    if (!href) continue;
    results.push({
      title: decode(anchor[2]),
      url: unwrapRedirect(decode(href)),
      snippet: snippets[results.length] ?? "",
    });
    if (results.length >= 8) break;
  }
  return results;
}

const SEARCH_ENDPOINTS = [
  { label: "html.duckduckgo.com", url: "https://html.duckduckgo.com/html/", parse: parseHtmlResults },
  { label: "lite.duckduckgo.com", url: "https://lite.duckduckgo.com/lite/", parse: parseLiteResults },
] as const;

function isTransient(error: unknown) {
  if (!(error instanceof RemoteStatusError)) return true; // network failures and timeouts may recover
  const { status } = error;
  return status === 403 || status === 408 || status === 425 || status === 429 || status >= 500;
}

async function searchDuckDuckGo(query: string) {
  const failures: string[] = [];
  for (const endpoint of SEARCH_ENDPOINTS) {
    for (let attempt = 1; attempt <= SEARCH_ATTEMPTS; attempt += 1) {
      const url = new URL(endpoint.url);
      url.searchParams.set("q", query);
      try {
        const { text } = await fetchRemote(url);
        const results = endpoint.parse(text);
        if (results.length) return { results, source: endpoint.label };
        failures.push(`${endpoint.label}: markup returned no parseable results`);
        break; // A different attempt will not repair changed markup.
      } catch (error) {
        failures.push(`${endpoint.label}: ${error instanceof Error ? error.message : "request failed"}`);
        if (!isTransient(error) || attempt === SEARCH_ATTEMPTS) break;
        await sleep(SEARCH_RETRY_DELAY_MS);
      }
    }
  }
  throw new Error(
    `DuckDuckGo search is unavailable right now (${[...new Set(failures)].join("; ")}). ` +
      "The shared endpoint is usually rate limiting the server. Retry in a minute, or answer from sources with web_fetch.",
  );
}

export async function executeWebTool(name: string, input: Record<string, unknown>) {
  if (name === "web_search") {
    const query = typeof input.query === "string" ? input.query.trim() : "";
    if (!query) throw new Error("web_search requires a non-empty query.");
    const { results, source } = await searchDuckDuckGo(query);
    const body = results
      .map((result, index) => `${index + 1}. ${result.title}\n${result.url}\n${result.snippet || "No snippet returned."}`)
      .join("\n\n");
    return `DuckDuckGo results for ${query} (${source}):\n\n${body}`;
  }
  if (name === "web_fetch") {
    if (typeof input.url !== "string") throw new Error("web_fetch requires a URL.");
    let page: Awaited<ReturnType<typeof fetchRemote>>;
    try {
      page = await fetchRemote(input.url);
    } catch (error) {
      if (error instanceof RemoteStatusError) {
        throw new Error(
          `Remote server returned ${error.status} for ${input.url}. ` +
            "The page may require authentication, block automated requests, or no longer exist.",
        );
      }
      throw error;
    }
    const { text, contentType, finalUrl } = page;
    const cleaned = contentType.includes("html")
      ? decode(text.replace(/<script\b[\s\S]*?<\/script>/gi, " ").replace(/<style\b[\s\S]*?<\/style>/gi, " ").replace(/<\/(?:p|div|li|h[1-6]|tr)>/gi, "\n"))
      : text;
    return `URL: ${finalUrl}\nContent-Type: ${contentType}\n\n${cleaned.slice(0, MAX_FETCH_CHARS)}${cleaned.length > MAX_FETCH_CHARS ? "\n… content truncated …" : ""}`;
  }
  throw new Error(`Unknown web tool: ${name}`);
}
