import type { ProviderTool } from "./provider";
import { assertFetchableUrl, fetchOutbound, fetchOutboundDetailed, signalWithTimeout } from "./url-security";

export { assertFetchableUrl };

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
  {
    name: "web_scrape",
    description:
      "Fetch a public HTTP(S) page and extract structured content: title, meta description, headings, links, images, and cleaned body text. Use this when you need a page's links/assets or cleaner structure than web_fetch. Does not execute JavaScript or reach private addresses.",
    inputSchema: { type: "object", properties: { url: { type: "string" } }, required: ["url"], additionalProperties: false },
  },
];

export const EXA_TOOLS: ProviderTool[] = [
  {
    name: "exa_search",
    description:
      "Search the web with Exa.ai (neural search). Returns ranked results with URLs, publish dates, and text highlights. Prefer this over web_search for semantic/company/research queries when available.",
    inputSchema: {
      type: "object",
      properties: {
        query: { type: "string" },
        numResults: { type: "integer", minimum: 1, maximum: 10 },
        includeDomains: { type: "array", items: { type: "string" } },
      },
      required: ["query"],
      additionalProperties: false,
    },
  },
];

/** Exa key resolution: server env wins; a device-saved capability key is the fallback. */
export function resolveExaApiKey(preferenceKey = ""): string {
  return process.env.EXA_API_KEY?.trim() || preferenceKey.trim();
}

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

/** Strip tags, decode HTML entities, and collapse whitespace. Shared with the research tools. */
export function decodeHtmlText(value: string) {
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
export async function fetchRemote(input: URL | string, callerSignal?: AbortSignal) {
  const url = assertFetchableUrl(input);
  const { signal, cleanup } = signalWithTimeout(callerSignal, REQUEST_TIMEOUT_MS);
  try {
    const { response, finalUrl } = await fetchOutboundDetailed(url, {
      headers: { "user-agent": "PocketHarness/1.0 (user-enabled research tool)", accept: "text/html,text/plain,application/json" },
      signal,
      cache: "no-store",
    }, { maxRedirects: MAX_REDIRECTS });
    if (!response.ok) throw new RemoteStatusError(response.status, response.statusText);
    return {
      text: await response.text(),
      contentType: response.headers.get("content-type") ?? "",
      finalUrl,
    };
  } finally {
    cleanup();
  }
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
    return [{ title: decodeHtmlText(link[2]), url: unwrapRedirect(decodeHtmlText(link[1])), snippet: decodeHtmlText(snippet) }];
  });
}

function parseLiteResults(text: string): SearchResult[] {
  const results: SearchResult[] = [];
  const snippets = Array.from(text.matchAll(/class=['"]result-snippet['"][^>]*>([\s\S]*?)<\/td>/gi)).map((match) => decodeHtmlText(match[1]));
  for (const anchor of text.matchAll(/<a\b([^>]*)>([\s\S]*?)<\/a>/gi)) {
    const attributes = anchor[1];
    if (!/class=['"]result-link['"]/i.test(attributes)) continue;
    const href = attributes.match(/href="([^"]*)"/i)?.[1] ?? attributes.match(/href='([^']*)'/i)?.[1];
    if (!href) continue;
    results.push({
      title: decodeHtmlText(anchor[2]),
      url: unwrapRedirect(decodeHtmlText(href)),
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

async function searchDuckDuckGo(query: string, signal?: AbortSignal) {
  const failures: string[] = [];
  for (const endpoint of SEARCH_ENDPOINTS) {
    for (let attempt = 1; attempt <= SEARCH_ATTEMPTS; attempt += 1) {
      if (signal?.aborted) throw signal.reason instanceof Error ? signal.reason : new Error("Cancelled");
      const url = new URL(endpoint.url);
      url.searchParams.set("q", query);
      try {
        const { text } = await fetchRemote(url, signal);
        const results = endpoint.parse(text);
        if (results.length) return { results, source: endpoint.label };
        failures.push(`${endpoint.label}: markup returned no parseable results`);
        break; // A different attempt will not repair changed markup.
      } catch (error) {
        if (signal?.aborted) throw signal.reason instanceof Error ? signal.reason : new Error("Cancelled");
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

export function resolveRemoteUrl(href: string, base: string): string | null {
  const cleaned = href.trim();
  if (!cleaned || cleaned.startsWith("#") || /^(javascript|mailto|tel|data):/i.test(cleaned)) return null;
  try {
    const url = new URL(cleaned, base);
    return url.protocol === "http:" || url.protocol === "https:" ? url.toString() : null;
  } catch {
    return null;
  }
}

/** Structured extraction for web_scrape: title/meta/headings/links/images plus cleaned text. */
function scrapeHtml(html: string, finalUrl: string): string {
  const title = decodeHtmlText(html.match(/<title[^>]*>([\s\S]*?)<\/title>/i)?.[1] ?? "");
  const metaDescription = decodeHtmlText(
    html.match(/<meta[^>]+(?:name|property)=["'](?:description|og:description)["'][^>]+content=["']([^"']*)["']/i)?.[1]
    ?? html.match(/<meta[^>]+content=["']([^"']*)["'][^>]+(?:name|property)=["'](?:description|og:description)["']/i)?.[1]
    ?? "",
  );
  const headings: string[] = [];
  for (const match of html.matchAll(/<h([1-3])\b[^>]*>([\s\S]*?)<\/h\1>/gi)) {
    const text = decodeHtmlText(match[2]);
    if (text) headings.push(`${"#".repeat(Number(match[1]))} ${text}`);
    if (headings.length >= 20) break;
  }
  const links: Array<{ text: string; url: string }> = [];
  const seenLinks = new Set<string>();
  for (const match of html.matchAll(/<a\b[^>]*href=["']([^"']+)["'][^>]*>([\s\S]*?)<\/a>/gi)) {
    const url = resolveRemoteUrl(match[1], finalUrl);
    if (!url || seenLinks.has(url)) continue;
    seenLinks.add(url);
    links.push({ text: decodeHtmlText(match[2]).slice(0, 80), url });
    if (links.length >= 50) break;
  }
  const images: string[] = [];
  const seenImages = new Set<string>();
  for (const match of html.matchAll(/<img\b[^>]*src=["']([^"']+)["']/gi)) {
    const url = resolveRemoteUrl(match[1], finalUrl);
    if (!url || seenImages.has(url)) continue;
    seenImages.add(url);
    images.push(url);
    if (images.length >= 20) break;
  }
  const bodyText = decodeHtmlText(
    html
      .replace(/<script\b[\s\S]*?<\/script>/gi, " ")
      .replace(/<style\b[\s\S]*?<\/style>/gi, " ")
      .replace(/<\/(?:p|div|li|h[1-6]|tr|section|article)>/gi, "\n"),
  );
  const sections = [`URL: ${finalUrl}`];
  if (title) sections.push(`Title: ${title}`);
  if (metaDescription) sections.push(`Description: ${metaDescription.slice(0, 500)}`);
  if (headings.length) sections.push(`Headings:\n${headings.join("\n")}`);
  if (links.length) sections.push(`Links (${links.length}):\n${links.map((link) => `- ${link.text || link.url} → ${link.url}`).join("\n")}`);
  if (images.length) sections.push(`Images (${images.length}):\n${images.map((url) => `- ${url}`).join("\n")}`);
  sections.push(`--- Text ---\n${bodyText.slice(0, MAX_FETCH_CHARS)}${bodyText.length > MAX_FETCH_CHARS ? "\n… content truncated …" : ""}`);
  return sections.join("\n\n");
}

export async function executeExaSearch(input: Record<string, unknown>, signal?: AbortSignal, preferenceKey = "") {
  const apiKey = resolveExaApiKey(preferenceKey);
  if (!apiKey) {
    throw new Error("Exa search is not configured. Set EXA_API_KEY on the server or add your Exa API key in Capabilities settings.");
  }
  const query = typeof input.query === "string" ? input.query.trim().slice(0, 500) : "";
  if (!query) throw new Error("exa_search requires a non-empty query.");
  const numResults = typeof input.numResults === "number" && Number.isFinite(input.numResults)
    ? Math.min(10, Math.max(1, Math.floor(input.numResults)))
    : 5;
  const includeDomains = Array.isArray(input.includeDomains)
    ? input.includeDomains
      .filter((value): value is string => typeof value === "string")
      .map((value) => value.trim().toLowerCase())
      .filter((value) => /^[a-z0-9.-]+\.[a-z]{2,}$/.test(value))
      .slice(0, 8)
    : [];
  const { signal: combined, cleanup } = signalWithTimeout(signal, 30_000);
  let response: Response;
  try {
    response = await fetchOutbound("https://api.exa.ai/search", {
      method: "POST",
      headers: { "content-type": "application/json", "x-api-key": apiKey },
      body: JSON.stringify({
        query,
        numResults,
        type: "auto",
        ...(includeDomains.length ? { includeDomains } : {}),
        contents: { highlights: { maxCharacters: 800 } },
      }),
      signal: combined,
      cache: "no-store",
    }, { label: "Exa search" });
  } finally {
    cleanup();
  }
  const text = await response.text();
  if (!response.ok) throw new Error(`Exa search failed with HTTP ${response.status}: ${text.slice(0, 300)}`);
  let parsed: { results?: Array<{ title?: string; url?: string; publishedDate?: string; author?: string; highlights?: string[]; text?: string }> };
  try {
    parsed = JSON.parse(text) as typeof parsed;
  } catch {
    throw new Error("Exa search returned an unreadable response.");
  }
  const results = (parsed.results ?? []).filter((item) => item && typeof item.url === "string");
  if (!results.length) return `Exa found no results for "${query}".`;
  const body = results.map((item, index) => {
    const highlight = (item.highlights ?? []).join(" ").trim() || (item.text ?? "").trim().slice(0, 800);
    const meta = [item.publishedDate, item.author].filter(Boolean).join(" · ");
    return `${index + 1}. ${item.title?.trim() || item.url}\n${item.url}${meta ? `\n${meta}` : ""}${highlight ? `\n${highlight}` : ""}`;
  }).join("\n\n");
  return `Exa results for ${query}:\n\n${body}`.slice(0, 30_000);
}

export async function executeWebTool(name: string, input: Record<string, unknown>, signal?: AbortSignal) {
  if (name === "web_search") {
    const query = typeof input.query === "string" ? input.query.trim() : "";
    if (!query) throw new Error("web_search requires a non-empty query.");
    const { results, source } = await searchDuckDuckGo(query, signal);
    const body = results
      .map((result, index) => `${index + 1}. ${result.title}\n${result.url}\n${result.snippet || "No snippet returned."}`)
      .join("\n\n");
    return `DuckDuckGo results for ${query} (${source}):\n\n${body}`;
  }
  if (name === "web_fetch") {
    if (typeof input.url !== "string") throw new Error("web_fetch requires a URL.");
    let page: Awaited<ReturnType<typeof fetchRemote>>;
    try {
      page = await fetchRemote(input.url, signal);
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
      ? decodeHtmlText(text.replace(/<script\b[\s\S]*?<\/script>/gi, " ").replace(/<style\b[\s\S]*?<\/style>/gi, " ").replace(/<\/(?:p|div|li|h[1-6]|tr)>/gi, "\n"))
      : text;
    return `URL: ${finalUrl}\nContent-Type: ${contentType}\n\n${cleaned.slice(0, MAX_FETCH_CHARS)}${cleaned.length > MAX_FETCH_CHARS ? "\n… content truncated …" : ""}`;
  }
  if (name === "web_scrape") {
    if (typeof input.url !== "string") throw new Error("web_scrape requires a URL.");
    let page: Awaited<ReturnType<typeof fetchRemote>>;
    try {
      page = await fetchRemote(input.url, signal);
    } catch (error) {
      if (error instanceof RemoteStatusError) {
        throw new Error(
          `Remote server returned ${error.status} for ${input.url}. ` +
            "The page may require authentication, block automated requests, or no longer exist.",
        );
      }
      throw error;
    }
    if (!page.contentType.includes("html")) {
      return `URL: ${page.finalUrl}\nContent-Type: ${page.contentType}\n\n${page.text.slice(0, MAX_FETCH_CHARS)}${page.text.length > MAX_FETCH_CHARS ? "\n… content truncated …" : ""}`;
    }
    return scrapeHtml(page.text, page.finalUrl);
  }
  throw new Error(`Unknown web tool: ${name}`);
}
