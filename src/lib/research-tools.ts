import type { AppPreferences } from "./app-preferences";
import type { ProviderTool } from "./provider";
import { fetchOutboundDetailed, signalWithTimeout } from "./url-security";
import { decodeHtmlText, fetchRemote, resolveRemoteUrl } from "./web-tools";

/**
 * Research and free-tier search tools. Wikipedia/arXiv/PubMed/HackerNews/
 * Yahoo/YouTube need no key; Brave/Tavily/Serper/SerpApi/Firecrawl/
 * OpenWeather/Giphy/Unsplash need a free API key (server env wins over the
 * device-saved preference, mirroring Exa). All fetches go through the SSRF-
 * guarded outbound layer.
 */

export type ResearchToolContext = { signal?: AbortSignal; preferences: AppPreferences };

function strInput(input: Record<string, unknown>, key: string): string {
  const value = input[key];
  return typeof value === "string" ? value.trim() : "";
}

function intInput(input: Record<string, unknown>, key: string, fallback: number, min: number, max: number): number {
  const value = input[key];
  const num = typeof value === "number" && Number.isFinite(value) ? Math.floor(value) : fallback;
  return Math.min(max, Math.max(min, num));
}

function envOrPref(envName: string, preferenceValue: string): string {
  return process.env[envName]?.trim() || preferenceValue.trim();
}

type JsonRecord = Record<string, unknown>;

function asRecord(value: unknown): JsonRecord {
  return value !== null && typeof value === "object" && !Array.isArray(value) ? (value as JsonRecord) : {};
}

function asArray(value: unknown): unknown[] {
  return Array.isArray(value) ? value : [];
}

function asString(value: unknown): string {
  return typeof value === "string" ? value : value === null || value === undefined ? "" : String(value);
}

async function fetchJson(url: string, options: { headers?: Record<string, string>; signal?: AbortSignal; timeoutMs?: number } = {}): Promise<unknown> {
  const { signal, cleanup } = signalWithTimeout(options.signal, options.timeoutMs ?? 30_000);
  try {
    const { response } = await fetchOutboundDetailed(url, {
      headers: { accept: "application/json", "user-agent": "PocketHarness/1.0 (user-enabled research tool)", ...(options.headers ?? {}) },
      signal,
      cache: "no-store",
    }, { maxRedirects: 5 });
    const text = await response.text();
    if (!response.ok) throw new Error(`Remote server returned ${response.status} for ${url}. ${text.slice(0, 200)}`.trim());
    try {
      return JSON.parse(text) as unknown;
    } catch {
      throw new Error("Remote server returned an unreadable response.");
    }
  } finally {
    cleanup();
  }
}

async function postJson(url: string, body: unknown, headers: Record<string, string>, options: { signal?: AbortSignal; timeoutMs?: number } = {}): Promise<unknown> {
  const { signal, cleanup } = signalWithTimeout(options.signal, options.timeoutMs ?? 30_000);
  try {
    const { response } = await fetchOutboundDetailed(url, {
      method: "POST",
      headers: { "content-type": "application/json", "user-agent": "PocketHarness/1.0 (user-enabled research tool)", ...headers },
      body: JSON.stringify(body),
      signal,
      cache: "no-store",
    }, { maxRedirects: 5 });
    const text = await response.text();
    if (!response.ok) throw new Error(`Remote server returned ${response.status} for ${url}. ${text.slice(0, 300)}`.trim());
    try {
      return JSON.parse(text) as unknown;
    } catch {
      throw new Error("Remote server returned an unreadable response.");
    }
  } finally {
    cleanup();
  }
}

function requireApiKey(label: string, key: string): string {
  if (!key) throw new Error(`${label} is not configured. Add its free API key in Capabilities settings (or set the matching env var on the server).`);
  return key;
}

// ---------------------------------------------------------------------------
// Tool definitions
// ---------------------------------------------------------------------------

const queryProp = { type: "string" } as const;

export const RESEARCH_TOOLS: ProviderTool[] = [
  {
    name: "wikipedia_search",
    description: "Search Wikipedia (no API key). Returns matching article titles, short descriptions, and URLs.",
    inputSchema: { type: "object", properties: { query: queryProp, limit: { type: "integer", minimum: 1, maximum: 10 } }, required: ["query"], additionalProperties: false },
  },
  {
    name: "wikipedia_page",
    description: "Fetch the plain-text intro/full extract of a Wikipedia article by exact title (e.g. \"Dhaka\"). Use wikipedia_search first if unsure of the title.",
    inputSchema: { type: "object", properties: { title: queryProp }, required: ["title"], additionalProperties: false },
  },
  {
    name: "arxiv_search",
    description: "Search arXiv research papers (no API key). Returns titles, arXiv links, publish dates, authors, and abstracts.",
    inputSchema: { type: "object", properties: { query: queryProp, maxResults: { type: "integer", minimum: 1, maximum: 10 } }, required: ["query"], additionalProperties: false },
  },
  {
    name: "pubmed_search",
    description: "Search PubMed biomedical literature (no API key). Returns titles, journals, publication dates, and authors for matching papers.",
    inputSchema: { type: "object", properties: { query: queryProp, maxResults: { type: "integer", minimum: 1, maximum: 10 } }, required: ["query"], additionalProperties: false },
  },
  {
    name: "hackernews_search",
    description: "Hacker News via the Algolia API (no key). mode=search (default, needs query), top (front page), or new (latest stories). Returns titles, links, points, and comment counts.",
    inputSchema: { type: "object", properties: { query: queryProp, mode: { type: "string", enum: ["search", "top", "new"] }, limit: { type: "integer", minimum: 1, maximum: 20 } }, additionalProperties: false },
  },
  {
    name: "stock_quote",
    description: "Yahoo Finance quote for a ticker symbol (e.g. AAPL, BRK.B, ^GSPC): current price, change vs previous close, day/52-week ranges, and recent daily closes. No API key; the unofficial chart endpoint occasionally rate-limits.",
    inputSchema: { type: "object", properties: { symbol: queryProp, range: { type: "string", enum: ["1d", "5d", "1mo", "3mo", "6mo", "1y", "2y", "5y"], description: "History window, default 5d" } }, required: ["symbol"], additionalProperties: false },
  },
  {
    name: "extract_article",
    description: "Fetch a web page and extract just the main article text (nav/ads/footers stripped, best article block chosen). Better than web_fetch for news/blog posts.",
    inputSchema: { type: "object", properties: { url: queryProp }, required: ["url"], additionalProperties: false },
  },
  {
    name: "crawl_website",
    description: "Bounded crawl starting at a URL: follows links (same domain by default, max 10 pages) and returns each page's title plus a text excerpt. Use for small sites/docs sections.",
    inputSchema: { type: "object", properties: { url: queryProp, maxPages: { type: "integer", minimum: 1, maximum: 10 }, includeExternal: { type: "boolean", description: "Follow links to other domains too (default false)" } }, required: ["url"], additionalProperties: false },
  },
  {
    name: "youtube_info",
    description: "Get a YouTube video's title, channel, and thumbnail via the public oEmbed endpoint (no API key).",
    inputSchema: { type: "object", properties: { url: queryProp }, required: ["url"], additionalProperties: false },
  },
  {
    name: "youtube_transcript",
    description: "Fetch a YouTube video's caption transcript (best effort via the public timedtext endpoint; some videos block automated caption access and will error). Optional language code hint like en or bn.",
    inputSchema: { type: "object", properties: { url: queryProp, language: { type: "string" } }, required: ["url"], additionalProperties: false },
  },
];

export const SEARXNG_TOOLS: ProviderTool[] = [
  {
    name: "searxng_search",
    description: "Search via your self-hosted SearXNG instance (configured in Capabilities). Returns titles, URLs, and snippets. The instance must have the JSON format enabled.",
    inputSchema: { type: "object", properties: { query: queryProp, categories: { type: "string", description: "Optional comma-separated categories, e.g. news,science" } }, required: ["query"], additionalProperties: false },
  },
];

export function resolveSearxngInstance(preferences: AppPreferences): string {
  return envOrPref("SEARXNG_URL", preferences.searxngUrl).replace(/\/+$/, "");
}

export const SEARCH_API_TOOLS: ProviderTool[] = [
  {
    name: "brave_search",
    description: "Brave Search API (free tier key required, configured in Capabilities). Returns web results with snippets.",
    inputSchema: { type: "object", properties: { query: queryProp, count: { type: "integer", minimum: 1, maximum: 10 } }, required: ["query"], additionalProperties: false },
  },
  {
    name: "tavily_search",
    description: "Tavily search API (free tier key required): web search tuned for AI agents, with an optional synthesized answer and result excerpts.",
    inputSchema: { type: "object", properties: { query: queryProp, maxResults: { type: "integer", minimum: 1, maximum: 10 }, includeAnswer: { type: "boolean" } }, required: ["query"], additionalProperties: false },
  },
  {
    name: "serper_search",
    description: "Serper.dev Google search (free tier key required). type=search (default) or type=news.",
    inputSchema: { type: "object", properties: { query: queryProp, type: { type: "string", enum: ["search", "news"] }, count: { type: "integer", minimum: 1, maximum: 10 } }, required: ["query"], additionalProperties: false },
  },
  {
    name: "serpapi_search",
    description: "SerpApi Google search (free tier key required). Returns organic results with snippets.",
    inputSchema: { type: "object", properties: { query: queryProp, num: { type: "integer", minimum: 1, maximum: 10 } }, required: ["query"], additionalProperties: false },
  },
  {
    name: "firecrawl_scrape",
    description: "Scrape a URL with Firecrawl (cloud free-tier key, or your self-hosted Firecrawl base URL from Capabilities / FIRECRAWL_BASE_URL): renders JavaScript and returns clean Markdown. Use when web_fetch/web_scrape fail on JS-heavy pages.",
    inputSchema: { type: "object", properties: { url: queryProp }, required: ["url"], additionalProperties: false },
  },
  {
    name: "weather",
    description: "Current weather from OpenWeather (free tier key required) by city name, or by latitude/longitude. Returns temperature, conditions, humidity, and wind.",
    inputSchema: { type: "object", properties: { city: queryProp, latitude: { type: "number" }, longitude: { type: "number" } }, additionalProperties: false },
  },
  {
    name: "giphy_search",
    description: "Search Giphy GIFs (free tier key required). Returns GIF page links and direct image URLs you can share or reference.",
    inputSchema: { type: "object", properties: { query: queryProp, limit: { type: "integer", minimum: 1, maximum: 25 } }, required: ["query"], additionalProperties: false },
  },
  {
    name: "unsplash_search",
    description: "Search Unsplash photos (free tier access key required). Returns photo pages, direct image URLs, and photographer credits.",
    inputSchema: { type: "object", properties: { query: queryProp, limit: { type: "integer", minimum: 1, maximum: 20 } }, required: ["query"], additionalProperties: false },
  },
];

/** Keys for each free-tier search tool (server env wins over device preference). */
export function searchApiKeyFor(toolName: string, preferences: AppPreferences): string {
  switch (toolName) {
    case "brave_search": return envOrPref("BRAVE_API_KEY", preferences.braveApiKey);
    case "tavily_search": return envOrPref("TAVILY_API_KEY", preferences.tavilyApiKey);
    case "serper_search": return envOrPref("SERPER_API_KEY", preferences.serperApiKey);
    case "serpapi_search": return envOrPref("SERPAPI_API_KEY", preferences.serpapiApiKey);
    case "firecrawl_scrape": return envOrPref("FIRECRAWL_API_KEY", preferences.firecrawlApiKey);
    case "weather": return envOrPref("OPENWEATHER_API_KEY", preferences.openWeatherApiKey);
    case "giphy_search": return envOrPref("GIPHY_API_KEY", preferences.giphyApiKey);
    case "unsplash_search": return envOrPref("UNSPLASH_ACCESS_KEY", preferences.unsplashApiKey);
    default: return "";
  }
}

export const FIRECRAWL_CLOUD_BASE_URL = "https://api.firecrawl.dev";

/**
 * Firecrawl API base URL: a self-hosted instance (FIRECRAWL_BASE_URL env, or
 * the device preference in Capabilities) wins over the cloud endpoint. A
 * self-hosted instance with auth disabled needs no API key; the cloud
 * endpoint still requires one.
 */
export function resolveFirecrawlBaseUrl(preferences: AppPreferences): string {
  const raw = envOrPref("FIRECRAWL_BASE_URL", preferences.firecrawlBaseUrl);
  if (!raw) return FIRECRAWL_CLOUD_BASE_URL;
  try {
    const parsed = new URL(raw);
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return FIRECRAWL_CLOUD_BASE_URL;
    return raw.replace(/\/+$/, "");
  } catch {
    return FIRECRAWL_CLOUD_BASE_URL;
  }
}

export function isFirecrawlBaseConfigured(preferences: AppPreferences): boolean {
  return Boolean(envOrPref("FIRECRAWL_BASE_URL", preferences.firecrawlBaseUrl));
}

export function availableSearchApiTools(preferences: AppPreferences): ProviderTool[] {
  return SEARCH_API_TOOLS.filter((tool) =>
    searchApiKeyFor(tool.name, preferences) !== ""
    || (tool.name === "firecrawl_scrape" && isFirecrawlBaseConfigured(preferences)));
}

// ---------------------------------------------------------------------------
// HTML helpers shared by extract_article / crawl_website
// ---------------------------------------------------------------------------

const REMOVABLE_BLOCKS = /<(script|style|nav|header|footer|aside|form|svg|iframe|button|noscript)\b[\s\S]*?<\/\1>/gi;

function cleanHtmlToText(html: string): string {
  const text = decodeHtmlText(
    html
      .replace(REMOVABLE_BLOCKS, " ")
      .replace(/<\/(?:p|div|li|h[1-6]|tr|section|article|blockquote|pre)>/gi, "\n")
      .replace(/<br\s*\/?>/gi, "\n"),
  );
  return text
    .split("\n")
    .map((line) => line.replace(/[ \t]+/g, " ").trim())
    .filter(Boolean)
    .join("\n");
}

function extractTitle(html: string): string {
  return decodeHtmlText(html.match(/<title[^>]*>([\s\S]*?)<\/title>/i)?.[1] ?? "");
}

function pageLinks(html: string, baseUrl: string): string[] {
  const links: string[] = [];
  const seen = new Set<string>();
  for (const match of html.matchAll(/<a\b[^>]*href=["']([^"']+)["'][^>]*>([\s\S]*?)<\/a>/gi)) {
    const url = resolveRemoteUrl(match[1], baseUrl);
    if (!url || seen.has(url)) continue;
    seen.add(url);
    links.push(url);
    if (links.length >= 200) break;
  }
  return links;
}

function extractArticleText(html: string): string {
  const withoutRemovable = html.replace(REMOVABLE_BLOCKS, " ");
  const segment =
    withoutRemovable.match(/<article\b[^>]*>([\s\S]*?)<\/article>/i)?.[1]
    ?? withoutRemovable.match(/<main\b[^>]*>([\s\S]*?)<\/main>/i)?.[1]
    ?? withoutRemovable.match(/<body\b[^>]*>([\s\S]*?)<\/body>/i)?.[1]
    ?? withoutRemovable;
  // Density pruning when we fell back to a whole page: drop link-heavy chunks.
  if (!/<article\b/i.test(withoutRemovable) && !/<main\b/i.test(withoutRemovable)) {
    const chunks = segment.split(/<\/(?:div|section)>/i);
    const kept: string[] = [];
    let keptChars = 0;
    for (const chunk of chunks) {
      const text = cleanHtmlToText(chunk);
      if (text.length < 120) continue;
      const linkText = [...chunk.matchAll(/<a\b[^>]*>([\s\S]*?)<\/a>/gi)].map((m) => decodeHtmlText(m[1])).join(" ").trim();
      if (linkText.length > text.length * 0.5) continue;
      kept.push(text);
      keptChars += text.length;
      if (keptChars > 60_000) break;
    }
    if (kept.length) return kept.join("\n\n");
  }
  return cleanHtmlToText(segment);
}

function hostOf(url: string): string {
  try {
    return new URL(url).hostname.toLowerCase().replace(/^www\./, "");
  } catch {
    return "";
  }
}

function youtubeVideoId(rawUrl: string): string | null {
  const match = rawUrl.match(/(?:youtube\.com\/(?:watch\?v=|shorts\/|embed\/|live\/|v\/)|youtu\.be\/)([A-Za-z0-9_-]{11})/);
  return match?.[1] ?? (/^[A-Za-z0-9_-]{11}$/.test(rawUrl.trim()) ? rawUrl.trim() : null);
}

// ---------------------------------------------------------------------------
// Executors
// ---------------------------------------------------------------------------

export async function executeResearchTool(name: string, input: Record<string, unknown>, context: ResearchToolContext): Promise<string> {
  const { signal, preferences } = context;

  if (name === "wikipedia_search") {
    const query = strInput(input, "query");
    if (!query) throw new Error("wikipedia_search requires a query.");
    const limit = intInput(input, "limit", 8, 1, 10);
    const parsed = await fetchJson(
      `https://en.wikipedia.org/w/api.php?action=opensearch&search=${encodeURIComponent(query)}&limit=${limit}&namespace=0&format=json`,
      { signal },
    );
    const titles = Array.isArray(parsed) && Array.isArray(parsed[1]) ? (parsed[1] as unknown[]).map(asString) : [];
    const descriptions = Array.isArray(parsed) && Array.isArray(parsed[2]) ? (parsed[2] as unknown[]).map(asString) : [];
    const urls = Array.isArray(parsed) && Array.isArray(parsed[3]) ? (parsed[3] as unknown[]).map(asString) : [];
    if (!titles.length) return `Wikipedia found no articles for "${query}".`;
    return titles.map((title, i) => `${i + 1}. ${title}\n${urls[i] ?? ""}${descriptions[i] ? `\n${descriptions[i]}` : ""}`).join("\n\n");
  }

  if (name === "wikipedia_page") {
    const title = strInput(input, "title");
    if (!title) throw new Error("wikipedia_page requires a title.");
    const parsed = asRecord(await fetchJson(
      `https://en.wikipedia.org/w/api.php?action=query&prop=extracts&explaintext=1&format=json&formatversion=2&titles=${encodeURIComponent(title)}`,
      { signal },
    ));
    const pages = asArray(asRecord(parsed.query).pages).map(asRecord);
    const page = pages[0];
    if (!page || page.missing !== undefined) throw new Error(`Wikipedia article not found: ${title}. Use wikipedia_search to find the exact title.`);
    const pageTitle = asString(page.title) || title;
    const extract = asString(page.extract).trim();
    const url = `https://en.wikipedia.org/wiki/${encodeURIComponent(pageTitle.replace(/ /g, "_"))}`;
    return `${pageTitle}\n${url}\n\n${extract.slice(0, 12_000)}${extract.length > 12_000 ? "\n… content truncated …" : ""}`;
  }

  if (name === "arxiv_search") {
    const query = strInput(input, "query");
    if (!query) throw new Error("arxiv_search requires a query.");
    const maxResults = intInput(input, "maxResults", 5, 1, 10);
    const page = await fetchRemote(
      `https://export.arxiv.org/api/query?search_query=all:${encodeURIComponent(query)}&start=0&max_results=${maxResults}&sortBy=relevance`,
      signal,
    );
    const entries = [...page.text.matchAll(/<entry>([\s\S]*?)<\/entry>/g)].map((m) => m[1]);
    if (!entries.length) return `arXiv found no papers for "${query}".`;
    const blocks = entries.map((entry, i) => {
      const field = (tag: string) => decodeHtmlText(entry.match(new RegExp(`<${tag}[^>]*>([\\s\\S]*?)</${tag}>`))?.[1] ?? "");
      const authors = [...entry.matchAll(/<author>[\s\S]*?<name>([\s\S]*?)<\/name>/g)].map((m) => decodeHtmlText(m[1]));
      const summary = field("summary").slice(0, 600);
      return `${i + 1}. ${field("title")}\n${field("id")}\nPublished: ${field("published").slice(0, 10)}${authors.length ? ` · Authors: ${authors.slice(0, 4).join(", ")}` : ""}\n${summary}`;
    });
    return `arXiv results for "${query}":\n\n${blocks.join("\n\n")}`;
  }

  if (name === "pubmed_search") {
    const query = strInput(input, "query");
    if (!query) throw new Error("pubmed_search requires a query.");
    const maxResults = intInput(input, "maxResults", 5, 1, 10);
    const search = asRecord(await fetchJson(
      `https://eutils.ncbi.nlm.nih.gov/entrez/eutils/esearch.fcgi?db=pubmed&term=${encodeURIComponent(query)}&retmode=json&retmax=${maxResults}`,
      { signal },
    ));
    const ids = asArray(asRecord(search.result).idlist).map(asString).filter(Boolean);
    if (!ids.length) return `PubMed found no papers for "${query}".`;
    const summariesRoot = asRecord(await fetchJson(
      `https://eutils.ncbi.nlm.nih.gov/entrez/eutils/esummary.fcgi?db=pubmed&id=${ids.join(",")}&retmode=json`,
      { signal },
    ));
    const result = asRecord(summariesRoot.result);
    const blocks = ids.map((id, i) => {
      const item = asRecord(result[id]);
      const authors = asArray(item.authors).map((a) => asString(asRecord(a).name)).filter(Boolean);
      return `${i + 1}. ${asString(item.title)}\nhttps://pubmed.ncbi.nlm.nih.gov/${id}/\n${[asString(item.source), asString(item.pubdate)].filter(Boolean).join(" · ")}${authors.length ? `\nAuthors: ${authors.slice(0, 4).join(", ")}${authors.length > 4 ? " et al." : ""}` : ""}`;
    });
    return `PubMed results for "${query}":\n\n${blocks.join("\n\n")}`;
  }

  if (name === "hackernews_search") {
    const mode = strInput(input, "mode") || "search";
    const limit = intInput(input, "limit", 10, 1, 20);
    let endpoint: string;
    if (mode === "top") endpoint = `https://hn.algolia.com/api/v1/search?tags=front_page&hitsPerPage=${limit}`;
    else if (mode === "new") endpoint = `https://hn.algolia.com/api/v1/search_by_date?tags=story&hitsPerPage=${limit}`;
    else {
      const query = strInput(input, "query");
      if (!query) throw new Error("hackernews_search with mode=search requires a query.");
      endpoint = `https://hn.algolia.com/api/v1/search?query=${encodeURIComponent(query)}&tags=story&hitsPerPage=${limit}`;
    }
    const parsed = asRecord(await fetchJson(endpoint, { signal }));
    const hits = asArray(parsed.hits).map(asRecord);
    if (!hits.length) return "Hacker News returned no stories.";
    return hits.map((hit, i) => {
      const title = asString(hit.title) || asString(hit.story_title);
      const url = asString(hit.url) || `https://news.ycombinator.com/item?id=${asString(hit.objectID)}`;
      const meta = [`${asString(hit.points) || "0"} points`, `by ${asString(hit.author)}`, `${asString(hit.num_comments) || "0"} comments`].join(" · ");
      return `${i + 1}. ${title}\n${url}\n${meta}`;
    }).join("\n\n");
  }

  if (name === "stock_quote") {
    const symbol = strInput(input, "symbol").toUpperCase();
    if (!/^[A-Z0-9.^=-]{1,20}$/.test(symbol)) throw new Error("stock_quote requires a ticker symbol like AAPL, BRK.B, or ^GSPC.");
    const range = ["1d", "5d", "1mo", "3mo", "6mo", "1y", "2y", "5y"].includes(strInput(input, "range")) ? strInput(input, "range") : "5d";
    const interval = range === "1d" ? "15m" : "1d";
    const parsed = asRecord(await fetchJson(
      `https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(symbol)}?range=${range}&interval=${interval}`,
      { signal, headers: { accept: "application/json" } },
    ));
    const chart = asRecord(parsed.chart);
    const chartError = asRecord(chart.error);
    if (asString(chartError.code) || asString(chartError.description)) {
      throw new Error(`Yahoo Finance could not return ${symbol}: ${asString(chartError.description) || asString(chartError.code)}`);
    }
    const result = asArray(chart.result).map(asRecord)[0];
    if (!result) throw new Error(`Yahoo Finance returned no data for ${symbol}.`);
    const meta = asRecord(result.meta);
    const price = typeof meta.regularMarketPrice === "number" ? meta.regularMarketPrice : null;
    const previous = typeof meta.chartPreviousClose === "number" ? meta.chartPreviousClose : typeof meta.previousClose === "number" ? meta.previousClose : null;
    const change = price !== null && previous !== null ? price - previous : null;
    const changePct = change !== null && previous ? (change / previous) * 100 : null;
    const quoteEntry = asArray(asRecord(result.indicators).quote).map(asRecord)[0] ?? {};
    const closes = asArray(quoteEntry.close).map((v) => (typeof v === "number" ? v : null));
    const timestamps = asArray(result.timestamp).map((v) => (typeof v === "number" ? v : null));
    const recent: string[] = [];
    for (let i = Math.max(0, closes.length - 7); i < closes.length; i += 1) {
      const close = closes[i];
      if (close === null) continue;
      const ts = timestamps[i];
      const day = ts ? new Date(ts * 1000).toISOString().slice(0, 10) : `bar ${i + 1}`;
      recent.push(`${day}: ${close}`);
    }
    const lines = [
      `${symbol} — ${asString(meta.longName) || asString(meta.shortName) || symbol} (${asString(meta.exchangeName) || asString(meta.fullExchangeName) || "?"})`,
      price !== null ? `Price: ${price} ${asString(meta.currency)}` : "Price: unavailable",
      change !== null && changePct !== null ? `Change: ${change >= 0 ? "+" : ""}${change.toFixed(2)} (${changePct >= 0 ? "+" : ""}${changePct.toFixed(2)}%) vs previous close` : "",
      typeof meta.regularMarketDayHigh === "number" && typeof meta.regularMarketDayLow === "number" ? `Day range: ${meta.regularMarketDayLow} – ${meta.regularMarketDayHigh}` : "",
      typeof meta.fiftyTwoWeekHigh === "number" && typeof meta.fiftyTwoWeekLow === "number" ? `52-week range: ${meta.fiftyTwoWeekLow} – ${meta.fiftyTwoWeekHigh}` : "",
      recent.length ? `\nRecent closes (${range}):\n${recent.join("\n")}` : "",
    ].filter(Boolean);
    return lines.join("\n");
  }

  if (name === "extract_article") {
    const url = strInput(input, "url");
    if (!url) throw new Error("extract_article requires a URL.");
    const page = await fetchRemote(url, signal);
    if (!page.contentType.toLowerCase().includes("html")) {
      return `URL: ${page.finalUrl}\nContent-Type: ${page.contentType}\n\n${page.text.slice(0, 60_000)}`;
    }
    const title = extractTitle(page.text);
    const body = extractArticleText(page.text).slice(0, 60_000);
    return `URL: ${page.finalUrl}${title ? `\nTitle: ${title}` : ""}\n\n${body || "(No readable article text found on this page.)"}`;
  }

  if (name === "crawl_website") {
    const seed = strInput(input, "url");
    if (!seed) throw new Error("crawl_website requires a URL.");
    const maxPages = intInput(input, "maxPages", 5, 1, 10);
    const includeExternal = input.includeExternal === true;
    const seedHost = hostOf(seed);
    const queue: string[] = [seed];
    const visited = new Set<string>();
    const summaries: string[] = [];
    while (queue.length && summaries.filter((s) => !s.startsWith("FAILED")).length < maxPages && visited.size < maxPages + 4) {
      const current = queue.shift()!;
      if (visited.has(current)) continue;
      visited.add(current);
      try {
        const page = await fetchRemote(current, signal);
        if (!page.contentType.toLowerCase().includes("html")) {
          summaries.push(`## ${page.finalUrl}\n(non-HTML content, ${page.contentType})`);
          continue;
        }
        const title = extractTitle(page.text);
        const excerpt = extractArticleText(page.text).slice(0, 1_800);
        summaries.push(`## ${title || page.finalUrl}\n${page.finalUrl}\n${excerpt}`);
        for (const link of pageLinks(page.text, page.finalUrl)) {
          if (visited.has(link) || queue.includes(link)) continue;
          if (!includeExternal && hostOf(link) !== seedHost) continue;
          queue.push(link);
          if (queue.length >= 40) break;
        }
      } catch (error) {
        summaries.push(`FAILED ${current}: ${error instanceof Error ? error.message : "fetch failed"}`);
      }
    }
    return `Crawled ${summaries.length} page(s) starting at ${seed}:\n\n${summaries.join("\n\n")}`.slice(0, 60_000);
  }

  if (name === "youtube_info" || name === "youtube_transcript") {
    const rawUrl = strInput(input, "url");
    const videoId = youtubeVideoId(rawUrl);
    if (!videoId) throw new Error(`${name} requires a YouTube video URL (watch, shorts, live, or youtu.be link).`);
    const canonical = `https://www.youtube.com/watch?v=${videoId}`;
    if (name === "youtube_info") {
      const parsed = asRecord(await fetchJson(`https://www.youtube.com/oembed?url=${encodeURIComponent(canonical)}&format=json`, { signal }));
      return [
        asString(parsed.title) || "(untitled video)",
        `Channel: ${asString(parsed.author_name)}${asString(parsed.author_url) ? ` (${asString(parsed.author_url)})` : ""}`,
        canonical,
        asString(parsed.thumbnail_url) ? `Thumbnail: ${asString(parsed.thumbnail_url)}` : "",
      ].filter(Boolean).join("\n");
    }
    const languageHint = strInput(input, "language").toLowerCase();
    const listPage = await fetchRemote(`https://www.youtube.com/api/timedtext?v=${videoId}&type=list`, signal);
    const tracks: Array<{ lang: string; baseUrl: string }> = [];
    for (const match of listPage.text.matchAll(/<track\b([^>]*)\/>|<transcript_track\b([^>]*)>([\s\S]*?)<\/transcript_track>/g)) {
      const attrs = match[1] ?? match[2] ?? "";
      const lang = attrs.match(/lang_code="([^"]*)"/)?.[1] ?? "";
      const base = attrs.match(/base_url="([^"]*)"/)?.[1] ?? match[3]?.match(/<base_url>([\s\S]*?)<\/base_url>/)?.[1] ?? "";
      if (base) tracks.push({ lang, baseUrl: decodeHtmlText(base).replace(/&amp;/g, "&") });
    }
    if (!tracks.length) {
      throw new Error("No caption tracks were returned for this video. YouTube often blocks automated caption access; try web_fetch on the video page for the description, or paste the transcript as an attachment.");
    }
    const track = tracks.find((t) => t.lang.toLowerCase() === languageHint)
      ?? tracks.find((t) => t.lang.toLowerCase().startsWith("en"))
      ?? tracks[0];
    const captionUrl = /fmt=[^&]*/.test(track.baseUrl)
      ? track.baseUrl.replace(/fmt=[^&]*/, "fmt=json3")
      : `${track.baseUrl}${track.baseUrl.includes("?") ? "&" : "?"}fmt=json3`;
    const captionPage = await fetchRemote(captionUrl, signal);
    let parsed: unknown;
    try {
      parsed = JSON.parse(captionPage.text) as unknown;
    } catch {
      throw new Error("Caption track returned an unreadable response.");
    }
    const events = asArray(asRecord(parsed).events).map(asRecord);
    const transcript = events
      .map((event) => asArray(event.segs).map((seg) => asString(asRecord(seg).utf8)).join(""))
      .map((line) => line.replace(/\s+/g, " ").trim())
      .filter(Boolean)
      .join("\n");
    if (!transcript) throw new Error("The caption track contained no text.");
    return `Transcript for ${canonical} (language: ${track.lang || "unknown"}):\n\n${transcript.slice(0, 60_000)}`;
  }

  if (name === "searxng_search") {
    const instance = requireApiKey("SearXNG", resolveSearxngInstance(preferences));
    const query = strInput(input, "query");
    if (!query) throw new Error("searxng_search requires a query.");
    const categories = strInput(input, "categories");
    const parsed = asRecord(await fetchJson(
      `${instance}/search?q=${encodeURIComponent(query)}&format=json${categories ? `&categories=${encodeURIComponent(categories)}` : ""}`,
      { signal },
    ));
    const results = asArray(parsed.results).map(asRecord);
    if (!results.length) return `SearXNG found no results for "${query}".`;
    return results.slice(0, 10).map((r, i) => `${i + 1}. ${asString(r.title)}\n${asString(r.url)}\n${asString(r.content)}`).join("\n\n");
  }

  // ---- Free-tier search APIs (key-gated) ----

  if (name === "brave_search") {
    const key = requireApiKey("Brave Search", searchApiKeyFor(name, preferences));
    const query = strInput(input, "query");
    if (!query) throw new Error("brave_search requires a query.");
    const count = intInput(input, "count", 5, 1, 10);
    const parsed = asRecord(await fetchJson(
      `https://api.search.brave.com/res/v1/web/search?q=${encodeURIComponent(query)}&count=${count}`,
      { signal, headers: { "X-Subscription-Token": key } },
    ));
    const results = asArray(asRecord(parsed.web).results).map(asRecord);
    if (!results.length) return `Brave found no results for "${query}".`;
    return results.map((r, i) => `${i + 1}. ${asString(r.title)}\n${asString(r.url)}\n${asString(r.description)}`).join("\n\n");
  }

  if (name === "tavily_search") {
    const key = requireApiKey("Tavily", searchApiKeyFor(name, preferences));
    const query = strInput(input, "query");
    if (!query) throw new Error("tavily_search requires a query.");
    const parsed = asRecord(await postJson("https://api.tavily.com/search", {
      query,
      max_results: intInput(input, "maxResults", 5, 1, 10),
      include_answer: input.includeAnswer === true,
      search_depth: "basic",
    }, { Authorization: `Bearer ${key}` }, { signal }));
    const results = asArray(parsed.results).map(asRecord);
    const parts: string[] = [];
    if (asString(parsed.answer)) parts.push(`Answer: ${asString(parsed.answer)}`);
    if (results.length) parts.push(results.map((r, i) => `${i + 1}. ${asString(r.title)}\n${asString(r.url)}\n${asString(r.content).slice(0, 500)}`).join("\n\n"));
    return parts.length ? parts.join("\n\n") : `Tavily found no results for "${query}".`;
  }

  if (name === "serper_search") {
    const key = requireApiKey("Serper", searchApiKeyFor(name, preferences));
    const query = strInput(input, "query");
    if (!query) throw new Error("serper_search requires a query.");
    const useNews = strInput(input, "type") === "news";
    const parsed = asRecord(await postJson(
      useNews ? "https://google.serper.dev/news" : "https://google.serper.dev/search",
      { q: query, num: intInput(input, "count", 5, 1, 10) },
      { "X-API-KEY": key },
      { signal },
    ));
    const results = asArray(useNews ? parsed.news : parsed.organic).map(asRecord);
    if (!results.length) return `Serper found no results for "${query}".`;
    return results.map((r, i) => `${i + 1}. ${asString(r.title)}\n${asString(r.link)}\n${asString(r.snippet)}${useNews && asString(r.date) ? `\n${asString(r.date)}` : ""}`).join("\n\n");
  }

  if (name === "serpapi_search") {
    const key = requireApiKey("SerpApi", searchApiKeyFor(name, preferences));
    const query = strInput(input, "query");
    if (!query) throw new Error("serpapi_search requires a query.");
    const parsed = asRecord(await fetchJson(
      `https://serpapi.com/search.json?engine=google&q=${encodeURIComponent(query)}&num=${intInput(input, "num", 5, 1, 10)}&api_key=${encodeURIComponent(key)}`,
      { signal },
    ));
    const results = asArray(parsed.organic_results).map(asRecord);
    if (!results.length) return `SerpApi found no results for "${query}".`;
    return results.map((r, i) => `${i + 1}. ${asString(r.title)}\n${asString(r.link)}\n${asString(r.snippet)}`).join("\n\n");
  }

  if (name === "firecrawl_scrape") {
    const base = resolveFirecrawlBaseUrl(preferences);
    const key = searchApiKeyFor(name, preferences);
    if (!key && base === FIRECRAWL_CLOUD_BASE_URL) {
      throw new Error("Firecrawl is not configured. Add its free API key in Capabilities settings, or self-host Firecrawl and set its base URL there (or FIRECRAWL_BASE_URL on the server).");
    }
    const url = strInput(input, "url");
    if (!url) throw new Error("firecrawl_scrape requires a URL.");
    const parsed = asRecord(await postJson(`${base}/v2/scrape`, { url, formats: ["markdown"] }, key ? { Authorization: `Bearer ${key}` } : {}, { signal, timeoutMs: 60_000 }));
    if (parsed.success === false) throw new Error(`Firecrawl failed: ${asString(parsed.error) || "unknown error"}`);
    const data = asRecord(parsed.data);
    const markdown = asString(data.markdown);
    if (!markdown) throw new Error("Firecrawl returned no Markdown content for this URL.");
    return `URL: ${url}\n\n${markdown.slice(0, 60_000)}`;
  }

  if (name === "weather") {
    const key = requireApiKey("OpenWeather", searchApiKeyFor(name, preferences));
    const latitude = typeof input.latitude === "number" ? input.latitude : null;
    const longitude = typeof input.longitude === "number" ? input.longitude : null;
    const city = strInput(input, "city");
    let endpoint: string;
    if (latitude !== null && longitude !== null) endpoint = `https://api.openweathermap.org/data/2.5/weather?lat=${latitude}&lon=${longitude}&appid=${encodeURIComponent(key)}&units=metric`;
    else if (city) endpoint = `https://api.openweathermap.org/data/2.5/weather?q=${encodeURIComponent(city)}&appid=${encodeURIComponent(key)}&units=metric`;
    else throw new Error("weather requires a city, or latitude + longitude.");
    const parsed = asRecord(await fetchJson(endpoint, { signal }));
    const main = asRecord(parsed.main);
    const weather = asArray(parsed.weather).map(asRecord)[0] ?? {};
    const wind = asRecord(parsed.wind);
    const location = [asString(parsed.name), asString(asRecord(parsed.sys).country)].filter(Boolean).join(", ");
    return [
      `Weather in ${location || city || "requested location"}`,
      `Condition: ${asString(weather.description) || asString(weather.main) || "unknown"}`,
      typeof main.temp === "number" ? `Temperature: ${main.temp}°C (feels like ${asString(main.feels_like)}°C)` : "",
      typeof main.humidity === "number" ? `Humidity: ${main.humidity}%` : "",
      typeof wind.speed === "number" ? `Wind: ${wind.speed} m/s` : "",
    ].filter(Boolean).join("\n");
  }

  if (name === "giphy_search") {
    const key = requireApiKey("Giphy", searchApiKeyFor(name, preferences));
    const query = strInput(input, "query");
    if (!query) throw new Error("giphy_search requires a query.");
    const parsed = asRecord(await fetchJson(
      `https://api.giphy.com/v1/gifs/search?q=${encodeURIComponent(query)}&api_key=${encodeURIComponent(key)}&limit=${intInput(input, "limit", 10, 1, 25)}&rating=g`,
      { signal },
    ));
    const results = asArray(parsed.data).map(asRecord);
    if (!results.length) return `Giphy found no GIFs for "${query}".`;
    return results.map((gif, i) => {
      const images = asRecord(gif.images);
      const direct = asString(asRecord(images.downsized).url) || asString(asRecord(images.original).url);
      return `${i + 1}. ${asString(gif.title) || query}\nPage: ${asString(gif.url)}\nGIF: ${direct}${asString(gif.username) ? `\nBy: ${asString(gif.username)}` : ""}`;
    }).join("\n\n");
  }

  if (name === "unsplash_search") {
    const key = requireApiKey("Unsplash", searchApiKeyFor(name, preferences));
    const query = strInput(input, "query");
    if (!query) throw new Error("unsplash_search requires a query.");
    const parsed = asRecord(await fetchJson(
      `https://api.unsplash.com/search/photos?query=${encodeURIComponent(query)}&page=1&per_page=${intInput(input, "limit", 10, 1, 20)}`,
      { signal, headers: { Authorization: `Client-ID ${key}` } },
    ));
    const results = asArray(parsed.results).map(asRecord);
    if (!results.length) return `Unsplash found no photos for "${query}".`;
    return results.map((photo, i) => {
      const user = asRecord(photo.user);
      return `${i + 1}. ${asString(photo.alt_description) || asString(photo.description) || query}\nPage: ${asString(asRecord(photo.links).html)}\nImage: ${asString(asRecord(photo.urls).raw)}\nPhoto by ${asString(user.name)}`;
    }).join("\n\n");
  }

  throw new Error(`Unknown research tool: ${name}`);
}
