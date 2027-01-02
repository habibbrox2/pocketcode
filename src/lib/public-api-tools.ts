import type { ProviderTool } from "./provider";
import { fetchOutboundDetailed, signalWithTimeout } from "./url-security";
import { decodeHtmlText, fetchRemote } from "./web-tools";
import { formatStarCount, parseTrendingHtml } from "./github-trending";

/**
 * Runtime public-API pack, inspired by github.com/public-apis/public-apis:
 * a live catalog browser (the upstream README is fetched and parsed at
 * runtime), a generic SSRF-guarded API GET tool for any other public API,
 * and curated typed tools for reliable no-key APIs. Everything is fetched
 * live — nothing is vendored. Gated like the research pack (network egress
 * + web search enabled).
 */

function strInput(input: Record<string, unknown>, key: string): string {
  const value = input[key];
  return typeof value === "string" ? value.trim() : "";
}

function intInput(input: Record<string, unknown>, key: string, fallback: number, min: number, max: number): number {
  const value = input[key];
  const num = typeof value === "number" && Number.isFinite(value) ? Math.floor(value) : fallback;
  return Math.min(max, Math.max(min, num));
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

function asNumber(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

/** Parse "owner/repo" (or separate owner/repo inputs) for the GitHub tools. */
function parseRepoSlug(input: Record<string, unknown>): string {
  const direct = strInput(input, "repo") || strInput(input, "full_name");
  const owner = strInput(input, "owner");
  const repo = strInput(input, "name");
  const slug = direct || (owner && repo ? `${owner}/${repo}` : "");
  if (!/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(slug)) {
    throw new Error('Expected a GitHub repo as "owner/name" (e.g. "shikijs/shiki").');
  }
  return slug;
}

async function fetchJsonPublic(url: string, options: { headers?: Record<string, string>; signal?: AbortSignal; timeoutMs?: number } = {}): Promise<unknown> {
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

// ---------------------------------------------------------------------------
// Catalog parsing (pure; unit-tested)
// ---------------------------------------------------------------------------

export type PublicApiEntry = {
  title: string;
  url: string;
  description: string;
  auth: string;
  https: string;
  cors: string;
  category: string;
};

const CATALOG_ROW_LINK = /^\[([^\]]+)\]\(([^)\s]+)\)$/;

/**
 * Parse the public-apis README into entries. Tracks `### Category` headings;
 * handles both the standard 5-column tables and the 3-column featured rows.
 */
export function parsePublicApiCatalog(markdown: string): PublicApiEntry[] {
  const entries: PublicApiEntry[] = [];
  let category = "";
  for (const line of markdown.split("\n")) {
    const heading = line.match(/^###\s+(.+?)\s*$/);
    if (heading) {
      category = heading[1].replace(/\s*\(\d+\)\s*$/, "").trim();
      continue;
    }
    if (!line.startsWith("|")) continue;
    const cells = line.split("|").map((cell) => cell.trim());
    // cells: ["", titleCell, description, ...rest, ""]
    if (cells.length < 4) continue;
    const link = cells[1].match(CATALOG_ROW_LINK);
    if (!link) continue;
    const standard = cells.length >= 7;
    entries.push({
      title: link[1].trim(),
      url: link[2].trim(),
      description: cells[2],
      auth: standard ? cells[3] : "",
      https: standard ? cells[4] : "",
      cors: standard ? cells[5] : "",
      category,
    });
  }
  return entries;
}

export function searchPublicApiCatalog(entries: PublicApiEntry[], query: string, category: string): PublicApiEntry[] {
  const terms = query.toLowerCase().split(/\s+/).filter(Boolean);
  const wantedCategory = category.trim().toLowerCase();
  const scored: Array<{ entry: PublicApiEntry; score: number }> = [];
  for (const entry of entries) {
    if (wantedCategory && !entry.category.toLowerCase().includes(wantedCategory)) continue;
    if (!terms.length) {
      scored.push({ entry, score: 0 });
      continue;
    }
    const haystack = `${entry.title} ${entry.description} ${entry.category}`.toLowerCase();
    let score = 0;
    let matched = true;
    for (const term of terms) {
      if (!haystack.includes(term)) { matched = false; break; }
      score += entry.title.toLowerCase().includes(term) ? 3 : 1;
    }
    if (matched) scored.push({ entry, score });
  }
  scored.sort((a, b) => b.score - a.score);
  return scored.slice(0, 25).map((s) => s.entry);
}

// ---------------------------------------------------------------------------
// Tool definitions
// ---------------------------------------------------------------------------

const q = { type: "string" } as const;
const limitProp = { type: "integer", minimum: 1, maximum: 25 } as const;

export const PUBLIC_API_TOOLS: ProviderTool[] = [
  {
    name: "public_api_catalog",
    description: "Browse the live github.com/public-apis/public-apis catalog (1,400+ free APIs): search by keyword and/or category (e.g. 'Weather', 'Finance', 'Entertainment'). Returns API names, descriptions, homepages, and auth/CORS info. With no query it returns category counts. Use public_api_get to call any catalog entry that needs no key.",
    inputSchema: { type: "object", properties: { query: q, category: q }, additionalProperties: false },
  },
  {
    name: "public_api_get",
    description: "GET any public http(s) API URL at runtime and return the JSON (or text) response, capped. Use for public APIs not covered by a typed tool (find them via public_api_catalog). Private/loopback addresses are blocked.",
    inputSchema: { type: "object", properties: { url: q }, required: ["url"], additionalProperties: false },
  },
  {
    name: "openalex_search",
    description: "Search OpenAlex scholarly works (no key): titles, years, citation counts, DOIs, and landing pages.",
    inputSchema: { type: "object", properties: { query: q, limit: limitProp }, required: ["query"], additionalProperties: false },
  },
  {
    name: "semantic_scholar_search",
    description: "Search Semantic Scholar papers (no key): titles, years, citation counts, authors, and abstracts.",
    inputSchema: { type: "object", properties: { query: q, limit: limitProp }, required: ["query"], additionalProperties: false },
  },
  {
    name: "world_bank_data",
    description: "World Bank development indicator for a country by ISO code (e.g. BD, USA, DEU), newest values first. indicator defaults to GDP (NY.GDP.MKTP.CD); try SP.POP.TOTL (population), NY.GDP.PCAP.CD (GDP per capita), SI.POV.DDAY (poverty headcount).",
    inputSchema: { type: "object", properties: { country: q, indicator: q }, required: ["country"], additionalProperties: false },
  },
  {
    name: "iss_position",
    description: "Current International Space Station position (latitude, longitude, altitude, velocity, visibility) from wheretheiss.at. No key.",
    inputSchema: { type: "object", properties: {}, additionalProperties: false },
  },
  {
    name: "github_repo_search",
    description: "Search public GitHub repositories (unauthenticated API): names, descriptions, stars, languages, and URLs. Optional language filter.",
    inputSchema: { type: "object", properties: { query: q, language: q, limit: limitProp }, required: ["query"], additionalProperties: false },
  },
  {
    name: "github_trending",
    description: "Today's trending GitHub repositories (github.com/trending): rank, owner/name, description, language, stars/forks, and stars gained in the period. Optional language (e.g. TypeScript, Python, Rust) and since (daily, weekly, monthly — default daily). Use for 'what's trending on GitHub' or to find hot new projects.",
    inputSchema: { type: "object", properties: { language: q, since: q, limit: limitProp }, additionalProperties: false },
  },
  {
    name: "github_repo_info",
    description: "Detailed info for one public GitHub repo given as owner/name: description, stars, forks, license, topics, primary language, created/updated/pushed dates, homepage, open issues, default branch, and fork/archived flags. Use before recommending or installing a repo found via github_repo_search or github_trending.",
    inputSchema: { type: "object", properties: { repo: q }, required: ["repo"], additionalProperties: false },
  },
  {
    name: "github_readme",
    description: "Fetch a public repo's README as text (owner/name, truncated to ~6000 chars). Use to learn what a project does and how to install or use it.",
    inputSchema: { type: "object", properties: { repo: q }, required: ["repo"], additionalProperties: false },
  },
  {
    name: "github_releases",
    description: "Latest releases of a public GitHub repo (owner/name): tag, name, publish date, prerelease flag, total asset downloads, and release URL. Use to find the current version to install.",
    inputSchema: { type: "object", properties: { repo: q, limit: limitProp }, required: ["repo"], additionalProperties: false },
  },
  {
    name: "random_user",
    description: "Generate random user profiles (randomuser.me, no key): name, username, age, email, country. count 1-10, optional nationality code (e.g. US, GB, DE).",
    inputSchema: { type: "object", properties: { count: { type: "integer", minimum: 1, maximum: 10 }, nat: q }, additionalProperties: false },
  },
  {
    name: "dummyjson_products",
    description: "Search DummyJSON demo products (no key): titles, prices, categories, ratings, descriptions.",
    inputSchema: { type: "object", properties: { query: q, limit: limitProp }, additionalProperties: false },
  },
  {
    name: "geocode",
    description: "Geocode a place name to coordinates (OpenStreetMap Nominatim, no key), or reverse-geocode latitude/longitude to a place name. Provide query, or latitude+longitude.",
    inputSchema: { type: "object", properties: { query: q, latitude: { type: "number" }, longitude: { type: "number" }, limit: { type: "integer", minimum: 1, maximum: 10 } }, additionalProperties: false },
  },
  {
    name: "open_meteo_weather",
    description: "Current weather and daily forecast from Open-Meteo (no key) by city name, or by latitude/longitude: temperature, feels-like, humidity, wind, condition, today's high/low, sunrise/sunset.",
    inputSchema: { type: "object", properties: { city: q, latitude: { type: "number" }, longitude: { type: "number" } }, additionalProperties: false },
  },
  {
    name: "countries",
    description: "Country facts from REST Countries (no key): common/official name, capital, region, population, languages, currencies. Fuzzy name search.",
    inputSchema: { type: "object", properties: { query: q }, required: ["query"], additionalProperties: false },
  },
  {
    name: "ip_lookup",
    description: "Geolocate an IP address (ipapi.co, no key): city, region, country, organisation, timezone, coordinates. Omit ip for the caller's own IP as seen by the service.",
    inputSchema: { type: "object", properties: { ip: q }, additionalProperties: false },
  },
  {
    name: "open_library_search",
    description: "Search Open Library books (no key): titles, authors, first publish year, edition counts, and book pages.",
    inputSchema: { type: "object", properties: { query: q, limit: limitProp }, required: ["query"], additionalProperties: false },
  },
  {
    name: "tvmaze_search",
    description: "Search TV shows on TVMaze (no key): names, premiere years, ratings, genres, summaries, and pages.",
    inputSchema: { type: "object", properties: { query: q, limit: limitProp }, required: ["query"], additionalProperties: false },
  },
  {
    name: "music_search",
    description: "Search music tracks on Deezer (no key): track titles, artists, albums, and durations.",
    inputSchema: { type: "object", properties: { query: q, limit: limitProp }, required: ["query"], additionalProperties: false },
  },
  {
    name: "anime_search",
    description: "Search anime on MyAnimeList via Jikan (no key): titles, scores, years, episode counts, synopses, and pages.",
    inputSchema: { type: "object", properties: { query: q, limit: limitProp }, required: ["query"], additionalProperties: false },
  },
  {
    name: "pokemon",
    description: "Look up a Pokémon by name or id (PokéAPI, no key): types, abilities, base stats, height and weight.",
    inputSchema: { type: "object", properties: { name: q }, required: ["name"], additionalProperties: false },
  },
  {
    name: "rick_and_morty",
    description: "Search Rick and Morty characters (no key): names, status, species, origin, current location, episode counts.",
    inputSchema: { type: "object", properties: { query: q, limit: limitProp }, required: ["query"], additionalProperties: false },
  },
  {
    name: "currency_convert",
    description: "Convert an amount between currencies with live rates (open.er-api.com, no key). from defaults to USD, to defaults to EUR, amount defaults to 1.",
    inputSchema: { type: "object", properties: { from: q, to: q, amount: { type: "number" } }, additionalProperties: false },
  },
  {
    name: "crypto_prices",
    description: "Crypto prices from CoinPaprika (no key): top coins by market cap in USD with 24h change, or filter by symbol (e.g. BTC, ETH).",
    inputSchema: { type: "object", properties: { symbol: q }, additionalProperties: false },
  },
  {
    name: "cat_fact",
    description: "A random cat fact (catfact.ninja, no key).",
    inputSchema: { type: "object", properties: {}, additionalProperties: false },
  },
  {
    name: "trivia_question",
    description: "Random trivia questions from Open Trivia DB (no key): question, multiple-choice options, and the correct answer. amount 1-5, optional difficulty easy|medium|hard.",
    inputSchema: { type: "object", properties: { amount: { type: "integer", minimum: 1, maximum: 5 }, difficulty: q }, additionalProperties: false },
  },
  {
    name: "dictionary_word",
    description: "English dictionary definitions for a word (dictionaryapi.dev, no key): phonetics, parts of speech, and definitions.",
    inputSchema: { type: "object", properties: { word: q }, required: ["word"], additionalProperties: false },
  },
  {
    name: "name_insights",
    description: "Insights about a first name (agify + genderize + nationalize, no keys): estimated average age, likely gender with probability, and top nationalities.",
    inputSchema: { type: "object", properties: { name: q }, required: ["name"], additionalProperties: false },
  },
  {
    name: "open_food_facts",
    description: "Search Open Food Facts products (no key): product names, brands, and Nutri-Score grades.",
    inputSchema: { type: "object", properties: { query: q, limit: limitProp }, required: ["query"], additionalProperties: false },
  },
  {
    name: "translate_text",
    description: "Translate text with MyMemory (no key, daily quota). from defaults to en, to defaults to es; language codes like en, es, fr, bn, de.",
    inputSchema: { type: "object", properties: { text: q, from: q, to: q }, required: ["text"], additionalProperties: false },
  },
  {
    name: "nasa_apod",
    description: "NASA Astronomy Picture of the Day (public DEMO_KEY): title, date, explanation, and media URL. Optional date in YYYY-MM-DD.",
    inputSchema: { type: "object", properties: { date: q }, additionalProperties: false },
  },
];

export const PUBLIC_API_TOOL_NAMES = new Set(PUBLIC_API_TOOLS.map((tool) => tool.name));

// ---------------------------------------------------------------------------
// Executors
// ---------------------------------------------------------------------------

const WMO_WEATHER: Record<number, string> = {
  0: "clear sky", 1: "mainly clear", 2: "partly cloudy", 3: "overcast",
  45: "fog", 48: "depositing rime fog",
  51: "light drizzle", 53: "drizzle", 55: "dense drizzle",
  56: "freezing drizzle", 57: "freezing drizzle",
  61: "light rain", 63: "rain", 65: "heavy rain",
  66: "freezing rain", 67: "freezing rain",
  71: "light snow", 73: "snow", 75: "heavy snow", 77: "snow grains",
  80: "light showers", 81: "showers", 82: "violent showers",
  85: "snow showers", 86: "snow showers",
  95: "thunderstorm", 96: "thunderstorm with hail", 99: "thunderstorm with hail",
};

function formatDuration(totalSeconds: number): string {
  const m = Math.floor(totalSeconds / 60);
  const s = Math.round(totalSeconds % 60);
  return `${m}:${String(s).padStart(2, "0")}`;
}

export async function executePublicApiTool(name: string, input: Record<string, unknown>, signal?: AbortSignal): Promise<string> {
  if (name === "public_api_catalog") {
    const page = await fetchRemote("https://raw.githubusercontent.com/public-apis/public-apis/master/README.md", signal);
    const entries = parsePublicApiCatalog(page.text);
    if (!entries.length) throw new Error("The public-apis catalog returned no entries (upstream format may have changed).");
    const query = strInput(input, "query");
    const category = strInput(input, "category");
    if (!query && !category) {
      const counts = new Map<string, number>();
      for (const entry of entries) counts.set(entry.category || "Uncategorized", (counts.get(entry.category || "Uncategorized") ?? 0) + 1);
      const lines = [...counts.entries()].sort((a, b) => b[1] - a[1]).map(([cat, count]) => `- ${cat}: ${count}`);
      return `Public APIs catalog: ${entries.length} APIs in ${counts.size} categories (fetched live from github.com/public-apis/public-apis).\n\nCategories:\n${lines.join("\n")}\n\nCall again with query and/or category to list APIs, then public_api_get to call a no-key endpoint.`;
    }
    const matches = searchPublicApiCatalog(entries, query, category);
    if (!matches.length) return `No public APIs matched query="${query}" category="${category}". Try broader terms.`;
    return `Public API catalog matches (${matches.length}):\n\n` + matches.map((e) => {
      const meta = [e.auth && e.auth !== "No" ? `Auth: ${e.auth}` : "", e.https ? `HTTPS: ${e.https}` : "", e.cors ? `CORS: ${e.cors}` : ""].filter(Boolean).join("; ");
      return `${e.title} [${e.category || "Uncategorized"}] — ${e.description}\n${e.url}${meta ? `\n${meta}` : ""}`;
    }).join("\n\n");
  }

  if (name === "public_api_get") {
    const url = strInput(input, "url");
    if (!url) throw new Error("public_api_get requires a url.");
    const page = await fetchRemote(url, signal);
    try {
      const parsed = JSON.parse(page.text) as unknown;
      return `URL: ${page.finalUrl}\n\n${JSON.stringify(parsed, null, 1).slice(0, 12_000)}`;
    } catch {
      return `URL: ${page.finalUrl}\nContent-Type: ${page.contentType}\n\n${page.text.slice(0, 12_000)}`;
    }
  }

  if (name === "openalex_search") {
    const query = strInput(input, "query");
    if (!query) throw new Error("openalex_search requires a query.");
    const limit = intInput(input, "limit", 5, 1, 25);
    const parsed = asRecord(await fetchJsonPublic(`https://api.openalex.org/works?search=${encodeURIComponent(query)}&per-page=${limit}`, { signal }));
    const results = asArray(parsed.results).map(asRecord);
    if (!results.length) return `OpenAlex found no works for "${query}".`;
    return results.map((work, i) => {
      const landing = asString(asRecord(work.primary_location).landing_page_url) || asString(work.id);
      const meta = [asString(work.publication_year), work.cited_by_count !== undefined ? `${asString(work.cited_by_count)} citations` : "", asString(work.doi) ? `doi:${asString(work.doi).replace(/^https?:\/\/doi\.org\//, "")}` : ""].filter(Boolean).join(" · ");
      return `${i + 1}. ${asString(work.display_name)}\n${landing}${meta ? `\n${meta}` : ""}`;
    }).join("\n\n");
  }

  if (name === "semantic_scholar_search") {
    const query = strInput(input, "query");
    if (!query) throw new Error("semantic_scholar_search requires a query.");
    const limit = intInput(input, "limit", 5, 1, 25);
    const fields = "title,year,abstract,url,citationCount,authors";
    const parsed = asRecord(await fetchJsonPublic(`https://api.semanticscholar.org/graph/v1/paper/search?query=${encodeURIComponent(query)}&limit=${limit}&fields=${fields}`, { signal }));
    const results = asArray(parsed.data).map(asRecord);
    if (!results.length) return `Semantic Scholar found no papers for "${query}".`;
    return results.map((paper, i) => {
      const authors = asArray(paper.authors).map((a) => asString(asRecord(a).name)).filter(Boolean).slice(0, 3).join(", ");
      const abstract = asString(paper.abstract).trim();
      return `${i + 1}. ${asString(paper.title)}\n${asString(paper.url)}${[asString(paper.year), paper.citationCount !== undefined ? `${asString(paper.citationCount)} citations` : "", authors].filter(Boolean).join(" · ") ? `\n${[asString(paper.year), paper.citationCount !== undefined ? `${asString(paper.citationCount)} citations` : "", authors].filter(Boolean).join(" · ")}` : ""}${abstract ? `\n${abstract.slice(0, 400)}` : ""}`;
    }).join("\n\n");
  }

  if (name === "world_bank_data") {
    const country = strInput(input, "country").toUpperCase();
    if (!/^[A-Z]{2,3}$/.test(country)) throw new Error("world_bank_data requires a 2-3 letter country code like BD or USA.");
    const indicator = strInput(input, "indicator") || "NY.GDP.MKTP.CD";
    const parsed = await fetchJsonPublic(`https://api.worldbank.org/v2/country/${encodeURIComponent(country)}/indicator/${encodeURIComponent(indicator)}?format=json&per_page=10`, { signal });
    const rows = (Array.isArray(parsed) ? asArray(parsed[1]) : []).map(asRecord).filter((r) => r.value !== null && r.value !== undefined);
    if (!rows.length) throw new Error(`World Bank returned no data for ${country} / ${indicator}. Check the country code and indicator.`);
    const first = rows[0];
    const lines = [`${asString(asRecord(first.country).value) || country} — ${asString(asRecord(first.indicator).value) || indicator}`];
    for (const row of rows.slice(0, 10)) {
      const value = asNumber(row.value);
      lines.push(`${asString(row.date)}: ${value === null ? asString(row.value) : value.toLocaleString("en-US", { maximumFractionDigits: 2 })}`);
    }
    return lines.join("\n");
  }

  if (name === "iss_position") {
    const parsed = asRecord(await fetchJsonPublic("https://api.wheretheiss.at/v1/satellites/25544", { signal }));
    return [
      `ISS (NORAD 25544)${asString(parsed.visibility) ? ` — ${asString(parsed.visibility)}` : ""}`,
      `Latitude: ${asString(parsed.latitude)}, Longitude: ${asString(parsed.longitude)}`,
      `Altitude: ${asString(parsed.altitude)} km · Velocity: ${asString(parsed.velocity)} km/h`,
      asString(parsed.footprint) ? `Footprint: ${asString(parsed.footprint)} km` : "",
    ].filter(Boolean).join("\n");
  }

  if (name === "github_repo_search") {
    const query = strInput(input, "query");
    if (!query) throw new Error("github_repo_search requires a query.");
    const language = strInput(input, "language");
    const limit = intInput(input, "limit", 5, 1, 25);
    const q = encodeURIComponent(`${query}${language ? ` language:${language}` : ""}`);
    const parsed = asRecord(await fetchJsonPublic(`https://api.github.com/search/repositories?q=${q}&sort=stars&order=desc&per_page=${limit}`, { signal }));
    const items = asArray(parsed.items).map(asRecord);
    if (!items.length) return `GitHub found no repositories for "${query}".`;
    return items.map((repo, i) => {
      const meta = [`★ ${asString(repo.stargazers_count)}`, asString(repo.language), repo.fork === true ? "fork" : ""].filter(Boolean).join(" · ");
      return `${i + 1}. ${asString(repo.full_name)}\n${asString(repo.html_url)}${meta ? `\n${meta}` : ""}${asString(repo.description) ? `\n${asString(repo.description)}` : ""}`;
    }).join("\n\n");
  }

  if (name === "github_trending") {
    const language = strInput(input, "language");
    const sinceRaw = strInput(input, "since").toLowerCase();
    const since = sinceRaw === "weekly" || sinceRaw === "monthly" ? sinceRaw : "daily";
    const limit = intInput(input, "limit", 10, 1, 25);
    const langPath = language ? `/${encodeURIComponent(language.toLowerCase())}` : "";
    const { text: html } = await fetchRemote(`https://github.com/trending${langPath}?since=${since}`, signal);
    const repos = parseTrendingHtml(html, limit);
    if (!repos.length) throw new Error("GitHub trending page returned no repositories (layout may have changed).");
    const period = since === "daily" ? "today" : since === "weekly" ? "this week" : "this month";
    return `Trending on GitHub (${since}${language ? ` · ${language}` : ""}):\n\n` + repos.map((repo, i) => {
      const meta = [
        repo.stars !== null ? `★ ${formatStarCount(repo.stars)}` : "",
        repo.starsToday !== null ? `+${formatStarCount(repo.starsToday)} ${period}` : "",
        repo.language ?? "",
      ].filter(Boolean).join(" · ");
      return `${i + 1}. ${repo.fullName}${meta ? ` (${meta})` : ""}\n${repo.url}${repo.description ? `\n${repo.description}` : ""}`;
    }).join("\n\n");
  }

  if (name === "github_repo_info" || name === "github_readme" || name === "github_releases") {
    const slug = parseRepoSlug(input);
    const [owner, repoName] = slug.split("/");
    if (name === "github_repo_info") {
      const info = asRecord(await fetchJsonPublic(`https://api.github.com/repos/${owner}/${repoName}`, { signal }));
      if (!info.full_name) throw new Error(`Repository ${slug} not found.`);
      const license = asRecord(info.license);
      const topics = asArray(info.topics).map(asString).filter(Boolean);
      const lines = [
        `${asString(info.full_name)} — ${asString(info.description) || "no description"}`,
        asString(info.html_url),
        `Stars ${asString(info.stargazers_count)} · forks ${asString(info.forks_count)} · watchers ${asString(info.watchers_count)} · open issues ${asString(info.open_issues_count)}`,
        `Language ${asString(info.language) || "—"} · license ${asString(license.spdx_id) || "none detected"} · default branch ${asString(info.default_branch) || "—"} · size ${asString(info.size)} KB`,
        `Created ${asString(info.created_at).slice(0, 10)} · updated ${asString(info.updated_at).slice(0, 10)} · last push ${asString(info.pushed_at).slice(0, 10)}`,
        [info.fork === true ? "fork" : "", info.archived === true ? "archived" : "", asString(info.homepage) ? `homepage ${asString(info.homepage)}` : ""].filter(Boolean).join(" · "),
        topics.length ? `Topics: ${topics.join(", ")}` : "",
      ].filter(Boolean);
      return lines.join("\n");
    }
    if (name === "github_readme") {
      const readme = asRecord(await fetchJsonPublic(`https://api.github.com/repos/${owner}/${repoName}/readme`, { signal }));
      const encoded = asString(readme.content).replace(/\s+/g, "");
      if (!encoded) throw new Error(`No README found for ${slug}.`);
      const bytes = Uint8Array.from(atob(encoded), (ch) => ch.charCodeAt(0));
      const text = new TextDecoder().decode(bytes).trim();
      return `README for ${slug}:\n\n${text.slice(0, 6000)}${text.length > 6000 ? "\n…(truncated)" : ""}`;
    }
    const limit = intInput(input, "limit", 5, 1, 25);
    const releases = asArray(await fetchJsonPublic(`https://api.github.com/repos/${owner}/${repoName}/releases?per_page=${limit}`, { signal })).map(asRecord);
    if (!releases.length) return `${slug} has no published releases.`;
    return releases.map((release, i) => {
      const assets = asArray(release.assets).map(asRecord);
      const downloads = assets.reduce((sum, asset) => sum + (asNumber(asset.download_count) ?? 0), 0);
      const meta = [
        asString(release.published_at).slice(0, 10),
        release.prerelease === true ? "prerelease" : "",
        downloads ? `${formatStarCount(downloads)} downloads` : "",
      ].filter(Boolean).join(" · ");
      return `${i + 1}. ${asString(release.tag_name)}${asString(release.name) && asString(release.name) !== asString(release.tag_name) ? ` — ${asString(release.name)}` : ""}${meta ? ` (${meta})` : ""}\n${asString(release.html_url)}`;
    }).join("\n\n");
  }

  if (name === "random_user") {
    const count = intInput(input, "count", 1, 1, 10);
    const nat = strInput(input, "nat").toUpperCase();
    const suffix = nat && /^[A-Z]{2}$/.test(nat) ? `&nat=${nat}` : "";
    const parsed = asRecord(await fetchJsonPublic(`https://randomuser.me/api/?results=${count}${suffix}`, { signal }));
    const users = asArray(parsed.results).map(asRecord);
    if (!users.length) return "randomuser.me returned no users.";
    return users.map((user, i) => {
      const name = asRecord(user.name);
      const location = asRecord(user.location);
      const dob = asRecord(user.dob);
      return `${i + 1}. ${[asString(name.first), asString(name.last)].filter(Boolean).join(" ")} (@${asString(asRecord(user.login).username)})${dob.age !== undefined ? ` — age ${asString(dob.age)}` : ""}\n${asString(user.email)}${asString(location.country) ? ` · ${asString(location.country)}` : ""}`;
    }).join("\n\n");
  }

  if (name === "dummyjson_products") {
    const query = strInput(input, "query");
    const limit = intInput(input, "limit", 5, 1, 25);
    const endpoint = query ? `https://dummyjson.com/products/search?q=${encodeURIComponent(query)}&limit=${limit}` : `https://dummyjson.com/products?limit=${limit}`;
    const parsed = asRecord(await fetchJsonPublic(endpoint, { signal }));
    const products = asArray(parsed.products).map(asRecord);
    if (!products.length) return `DummyJSON found no products${query ? ` for "${query}"` : ""}.`;
    return products.map((p, i) => `${i + 1}. ${asString(p.title)} — $${asString(p.price)} (${asString(p.category)}${p.rating !== undefined ? `, ★${asString(p.rating)}` : ""})\n${asString(p.description).slice(0, 200)}`).join("\n\n");
  }

  if (name === "geocode") {
    const latitude = typeof input.latitude === "number" ? input.latitude : null;
    const longitude = typeof input.longitude === "number" ? input.longitude : null;
    if (latitude !== null && longitude !== null) {
      const parsed = asRecord(await fetchJsonPublic(`https://nominatim.openstreetmap.org/reverse?format=jsonv2&lat=${latitude}&lon=${longitude}&zoom=14`, { signal }));
      return `${latitude}, ${longitude} → ${asString(parsed.display_name) || "unknown place"}`;
    }
    const query = strInput(input, "query");
    if (!query) throw new Error("geocode requires a query, or latitude+longitude for reverse lookup.");
    const limit = intInput(input, "limit", 5, 1, 10);
    const parsed = await fetchJsonPublic(`https://nominatim.openstreetmap.org/search?format=jsonv2&limit=${limit}&q=${encodeURIComponent(query)}`, { signal });
    const places = asArray(parsed).map(asRecord);
    if (!places.length) return `No places matched "${query}".`;
    return places.map((p, i) => `${i + 1}. ${asString(p.display_name)}\n${asString(p.lat)}, ${asString(p.lon)}${asString(p.type) ? ` · ${asString(p.type)}` : ""}`).join("\n\n");
  }

  if (name === "open_meteo_weather") {
    let latitude = typeof input.latitude === "number" ? input.latitude : null;
    let longitude = typeof input.longitude === "number" ? input.longitude : null;
    let placeLabel = "";
    if (latitude === null || longitude === null) {
      const city = strInput(input, "city");
      if (!city) throw new Error("open_meteo_weather requires a city, or latitude+longitude.");
      const geo = asRecord(await fetchJsonPublic(`https://geocoding-api.open-meteo.com/v1/search?name=${encodeURIComponent(city)}&count=1`, { signal }));
      const hit = asArray(geo.results).map(asRecord)[0];
      if (!hit) throw new Error(`Open-Meteo geocoding found no place for "${city}".`);
      latitude = asNumber(hit.latitude);
      longitude = asNumber(hit.longitude);
      placeLabel = [asString(hit.name), asString(hit.country)].filter(Boolean).join(", ");
      if (latitude === null || longitude === null) throw new Error(`Open-Meteo geocoding returned no coordinates for "${city}".`);
    }
    const params = new URLSearchParams({
      latitude: String(latitude), longitude: String(longitude),
      current: "temperature_2m,relative_humidity_2m,apparent_temperature,weather_code,wind_speed_10m",
      daily: "temperature_2m_max,temperature_2m_min,sunrise,sunset,precipitation_probability_max",
      timezone: "auto", forecast_days: "4",
    });
    const parsed = asRecord(await fetchJsonPublic(`https://api.open-meteo.com/v1/forecast?${params.toString()}`, { signal }));
    const current = asRecord(parsed.current);
    const daily = asRecord(parsed.daily);
    const code = asNumber(current.weather_code);
    const days = asArray(daily.time).map(asString);
    const lines: string[] = [];
    lines.push(`Weather${placeLabel ? ` in ${placeLabel}` : ` for ${latitude}, ${longitude}`}${asString(parsed.timezone) ? ` (${asString(parsed.timezone)})` : ""}`);
    lines.push(`Now: ${asString(current.temperature_2m)}°C (feels like ${asString(current.apparent_temperature)}°C)${code !== null ? `, ${WMO_WEATHER[code] ?? `weather code ${code}`}` : ""} · humidity ${asString(current.relative_humidity_2m)}% · wind ${asString(current.wind_speed_10m)} km/h`);
    const maxes = asArray(daily.temperature_2m_max);
    const mins = asArray(daily.temperature_2m_min);
    const sunrises = asArray(daily.sunrise).map(asString);
    const sunsets = asArray(daily.sunset).map(asString);
    const precip = asArray(daily.precipitation_probability_max);
    for (let i = 0; i < Math.min(4, days.length); i += 1) {
      const parts = [days[i], `${asString(mins[i])}–${asString(maxes[i])}°C`];
      if (precip[i] !== null && precip[i] !== undefined) parts.push(`rain ${asString(precip[i])}%`);
      if (i === 0) {
        if (sunrises[0]) parts.push(`sunrise ${sunrises[0].slice(11)}`);
        if (sunsets[0]) parts.push(`sunset ${sunsets[0].slice(11)}`);
      }
      lines.push(parts.join(" · "));
    }
    return lines.join("\n");
  }

  if (name === "countries") {
    const query = strInput(input, "query");
    if (!query) throw new Error("countries requires a query.");
    let parsed: unknown;
    try {
      parsed = await fetchJsonPublic(`https://restcountries.com/v3.1/name/${encodeURIComponent(query)}?fields=name,capital,region,subregion,population,languages,currencies,cca3`, { signal });
    } catch {
      throw new Error(`No country found for "${query}". Try the common name or ISO code.`);
    }
    const list = asArray(parsed).map(asRecord);
    if (!list.length) return `No country found for "${query}".`;
    return list.slice(0, 3).map((c) => {
      const name = asRecord(c.name);
      const languages = Object.values(asRecord(c.languages)).map(asString).filter(Boolean).join(", ");
      const currencies = Object.entries(asRecord(c.currencies)).map(([code, v]) => `${asString(asRecord(v).name) || code} (${code})`).join(", ");
      const population = asNumber(c.population);
      return [
        `${asString(name.common)} (${asString(c.cca3)}) — ${asString(name.official)}`,
        `Capital: ${asArray(c.capital).map(asString).join(", ") || "n/a"} · ${[asString(c.region), asString(c.subregion)].filter(Boolean).join(" / ")}`,
        population !== null ? `Population: ${population.toLocaleString("en-US")}` : "",
        languages ? `Languages: ${languages}` : "",
        currencies ? `Currencies: ${currencies}` : "",
      ].filter(Boolean).join("\n");
    }).join("\n\n");
  }

  if (name === "ip_lookup") {
    const ip = strInput(input, "ip");
    const parsed = asRecord(await fetchJsonPublic(`https://ipapi.co/${encodeURIComponent(ip)}/json/`, { signal }));
    if (parsed.error === true || asString(parsed.reason)) throw new Error(`ipapi.co could not look up "${ip || "this address"}": ${asString(parsed.reason) || "unknown error"}`);
    return [
      `${asString(parsed.ip)} — ${[asString(parsed.city), asString(parsed.region), asString(parsed.country_name)].filter(Boolean).join(", ")}`,
      asString(parsed.org) ? `Organisation: ${asString(parsed.org)}` : "",
      asString(parsed.timezone) ? `Timezone: ${asString(parsed.timezone)}` : "",
      parsed.latitude !== undefined ? `Coordinates: ${asString(parsed.latitude)}, ${asString(parsed.longitude)}` : "",
    ].filter(Boolean).join("\n");
  }

  if (name === "open_library_search") {
    const query = strInput(input, "query");
    if (!query) throw new Error("open_library_search requires a query.");
    const limit = intInput(input, "limit", 5, 1, 25);
    const parsed = asRecord(await fetchJsonPublic(`https://openlibrary.org/search.json?q=${encodeURIComponent(query)}&limit=${limit}&fields=key,title,author_name,first_publish_year,edition_count`, { signal }));
    const docs = asArray(parsed.docs).map(asRecord);
    if (!docs.length) return `Open Library found no books for "${query}".`;
    return docs.map((d, i) => {
      const meta = [asArray(d.author_name).map(asString).filter(Boolean).slice(0, 3).join(", "), asString(d.first_publish_year), d.edition_count !== undefined ? `${asString(d.edition_count)} editions` : ""].filter(Boolean).join(" · ");
      return `${i + 1}. ${asString(d.title)}\nhttps://openlibrary.org${asString(d.key)}${meta ? `\n${meta}` : ""}`;
    }).join("\n\n");
  }

  if (name === "tvmaze_search") {
    const query = strInput(input, "query");
    if (!query) throw new Error("tvmaze_search requires a query.");
    const limit = intInput(input, "limit", 5, 1, 25);
    const parsed = await fetchJsonPublic(`https://api.tvmaze.com/search/shows?q=${encodeURIComponent(query)}`, { signal });
    const hits = asArray(parsed).map(asRecord).slice(0, limit);
    if (!hits.length) return `TVMaze found no shows for "${query}".`;
    return hits.map((hit, i) => {
      const show = asRecord(hit.show);
      const meta = [asString(show.premiered).slice(0, 4), show.rating !== undefined ? `★${asString(asRecord(show.rating).average)}` : "", asArray(show.genres).map(asString).join(", ")].filter(Boolean).join(" · ");
      const summary = decodeHtmlText(asString(show.summary)).slice(0, 300);
      return `${i + 1}. ${asString(show.name)}\n${asString(show.url)}${meta ? `\n${meta}` : ""}${summary ? `\n${summary}` : ""}`;
    }).join("\n\n");
  }

  if (name === "music_search") {
    const query = strInput(input, "query");
    if (!query) throw new Error("music_search requires a query.");
    const limit = intInput(input, "limit", 5, 1, 25);
    const parsed = asRecord(await fetchJsonPublic(`https://api.deezer.com/search?q=${encodeURIComponent(query)}&limit=${limit}`, { signal }));
    const tracks = asArray(parsed.data).map(asRecord);
    if (!tracks.length) return `Deezer found no tracks for "${query}".`;
    return tracks.map((t, i) => {
      const duration = asNumber(t.duration);
      return `${i + 1}. ${asString(t.title)} — ${asString(asRecord(t.artist).name)}\nAlbum: ${asString(asRecord(t.album).title)}${duration !== null ? ` · ${formatDuration(duration)}` : ""}`;
    }).join("\n\n");
  }

  if (name === "anime_search") {
    const query = strInput(input, "query");
    if (!query) throw new Error("anime_search requires a query.");
    const limit = intInput(input, "limit", 5, 1, 25);
    const parsed = asRecord(await fetchJsonPublic(`https://api.jikan.moe/v4/anime?q=${encodeURIComponent(query)}&limit=${limit}`, { signal }));
    const items = asArray(parsed.data).map(asRecord);
    if (!items.length) return `Jikan found no anime for "${query}".`;
    return items.map((a, i) => {
      const title = asString(a.title_english) || asString(a.title);
      const meta = [a.score !== undefined ? `★${asString(a.score)}` : "", asString(a.year), a.episodes !== undefined ? `${asString(a.episodes)} eps` : ""].filter(Boolean).join(" · ");
      return `${i + 1}. ${title}\n${asString(a.url)}${meta ? `\n${meta}` : ""}${asString(a.synopsis) ? `\n${asString(a.synopsis).slice(0, 300)}` : ""}`;
    }).join("\n\n");
  }

  if (name === "pokemon") {
    const raw = strInput(input, "name").toLowerCase();
    if (!/^[a-z0-9][a-z0-9-]*$/.test(raw)) throw new Error("pokemon requires a Pokémon name (letters, hyphens) or numeric id.");
    const parsed = asRecord(await fetchJsonPublic(`https://pokeapi.co/api/v2/pokemon/${encodeURIComponent(raw)}`, { signal }));
    const types = asArray(parsed.types).map((t) => asString(asRecord(asRecord(t).type).name)).filter(Boolean).join(", ");
    const abilities = asArray(parsed.abilities).map((a) => {
      const rec = asRecord(a);
      return `${asString(asRecord(rec.ability).name)}${rec.is_hidden === true ? " (hidden)" : ""}`;
    }).filter(Boolean).join(", ");
    const stats = asArray(parsed.stats).map((s) => {
      const rec = asRecord(s);
      return `${asString(asRecord(rec.stat).name)} ${asString(rec.base_stat)}`;
    }).filter(Boolean).join(", ");
    const height = asNumber(parsed.height);
    const weight = asNumber(parsed.weight);
    return [
      `${asString(parsed.name)} (#${asString(parsed.id)})${types ? ` — ${types}` : ""}`,
      height !== null ? `Height: ${height / 10} m` : "",
      weight !== null ? `Weight: ${weight / 10} kg` : "",
      abilities ? `Abilities: ${abilities}` : "",
      stats ? `Stats: ${stats}` : "",
      `https://pokeapi.co/api/v2/pokemon/${asString(parsed.id)}`,
    ].filter(Boolean).join("\n");
  }

  if (name === "rick_and_morty") {
    const query = strInput(input, "query");
    if (!query) throw new Error("rick_and_morty requires a character name query.");
    const limit = intInput(input, "limit", 5, 1, 25);
    const parsed = asRecord(await fetchJsonPublic(`https://rickandmortyapi.com/api/character/?name=${encodeURIComponent(query)}&page=1`, { signal }));
    const results = asArray(parsed.results).map(asRecord).slice(0, limit);
    if (!results.length) return `No characters matched "${query}".`;
    return results.map((c, i) => `${i + 1}. ${asString(c.name)} — ${asString(c.status)} / ${asString(c.species)}\nOrigin: ${asString(asRecord(c.origin).name)} · Location: ${asString(asRecord(c.location).name)} (${asArray(c.episode).length} episodes)`).join("\n\n");
  }

  if (name === "currency_convert") {
    const from = (strInput(input, "from") || "USD").toUpperCase();
    const to = (strInput(input, "to") || "EUR").toUpperCase();
    if (!/^[A-Z]{3}$/.test(from) || !/^[A-Z]{3}$/.test(to)) throw new Error("currency_convert requires 3-letter codes like USD and EUR.");
    const amount = typeof input.amount === "number" && Number.isFinite(input.amount) ? input.amount : 1;
    const parsed = asRecord(await fetchJsonPublic(`https://open.er-api.com/v6/latest/${from}`, { signal }));
    if (asString(parsed.result) !== "success") throw new Error(`Exchange rate lookup failed: ${asString(parsed["error-type"]) || "unknown error"}`);
    const rate = asNumber(asRecord(parsed.rates)[to]);
    if (rate === null) throw new Error(`No rate available for ${from} → ${to}.`);
    const converted = amount * rate;
    return `${amount} ${from} = ${converted.toLocaleString("en-US", { maximumFractionDigits: 4 })} ${to} (1 ${from} = ${rate} ${to}; rates updated ${asString(parsed.time_last_update_utc)})`;
  }

  if (name === "crypto_prices") {
    const symbol = strInput(input, "symbol").toUpperCase();
    const parsed = await fetchJsonPublic("https://api.coinpaprika.com/v1/tickers?limit=100&quotes=USD", { signal });
    let tickers = asArray(parsed).map(asRecord);
    if (symbol) tickers = tickers.filter((t) => asString(t.symbol).toUpperCase() === symbol);
    if (!tickers.length) return symbol ? `No coin found with symbol ${symbol} in the top 100.` : "CoinPaprika returned no tickers.";
    return tickers.slice(0, symbol ? 5 : 10).map((t, i) => {
      const quote = asRecord(asRecord(t.quotes).USD);
      const price = asNumber(quote.price);
      const change = asNumber(quote.percent_change_24h);
      return `${i + 1}. ${asString(t.name)} (${asString(t.symbol)})${price !== null ? ` — $${price.toLocaleString("en-US", { maximumFractionDigits: price < 1 ? 6 : 2 })}` : ""}${change !== null ? ` (${change >= 0 ? "+" : ""}${change.toFixed(2)}% 24h)` : ""} · rank #${asString(t.rank)}`;
    }).join("\n");
  }

  if (name === "cat_fact") {
    const parsed = asRecord(await fetchJsonPublic("https://catfact.ninja/fact", { signal }));
    return asString(parsed.fact) || "catfact.ninja returned no fact.";
  }

  if (name === "trivia_question") {
    const amount = intInput(input, "amount", 1, 1, 5);
    const difficulty = strInput(input, "difficulty").toLowerCase();
    const diffParam = ["easy", "medium", "hard"].includes(difficulty) ? `&difficulty=${difficulty}` : "";
    const parsed = asRecord(await fetchJsonPublic(`https://opentdb.com/api.php?amount=${amount}&type=multiple${diffParam}`, { signal }));
    if (asNumber(parsed.response_code) !== 0) throw new Error("Open Trivia DB returned no questions for those settings.");
    const results = asArray(parsed.results).map(asRecord);
    if (!results.length) return "Open Trivia DB returned no questions.";
    return results.map((r, i) => {
      const options = [...asArray(r.incorrect_answers).map((v) => decodeHtmlText(asString(v))), decodeHtmlText(asString(r.correct_answer))];
      return `${i + 1}. ${decodeHtmlText(asString(r.question))} (${asString(r.category)}${r.difficulty ? `, ${asString(r.difficulty)}` : ""})\n${options.map((o, idx) => `${String.fromCharCode(65 + idx)}. ${o}`).join("\n")}\nCorrect answer: ${decodeHtmlText(asString(r.correct_answer))}`;
    }).join("\n\n");
  }

  if (name === "dictionary_word") {
    const word = strInput(input, "word").toLowerCase();
    if (!word) throw new Error("dictionary_word requires a word.");
    let parsed: unknown;
    try {
      parsed = await fetchJsonPublic(`https://api.dictionaryapi.dev/api/v2/entries/en/${encodeURIComponent(word)}`, { signal });
    } catch {
      throw new Error(`No dictionary entry found for "${word}".`);
    }
    const entry = asArray(parsed).map(asRecord)[0];
    if (!entry) throw new Error(`No dictionary entry found for "${word}".`);
    const lines = [`${asString(entry.word)}${asString(entry.phonetic) ? ` (${asString(entry.phonetic)})` : ""}`];
    for (const meaning of asArray(entry.meanings).map(asRecord).slice(0, 3)) {
      lines.push("", asString(meaning.partOfSpeech));
      for (const def of asArray(meaning.definitions).map(asRecord).slice(0, 2)) {
        lines.push(`- ${asString(def.definition)}`);
      }
    }
    return lines.join("\n");
  }

  if (name === "name_insights") {
    const name = strInput(input, "name");
    if (!name) throw new Error("name_insights requires a name.");
    const encoded = encodeURIComponent(name);
    const [ageRaw, genderRaw, natRaw] = await Promise.allSettled([
      fetchJsonPublic(`https://api.agify.io/?name=${encoded}`, { signal }),
      fetchJsonPublic(`https://api.genderize.io/?name=${encoded}`, { signal }),
      fetchJsonPublic(`https://api.nationalize.io/?name=${encoded}`, { signal }),
    ]);
    const lines = [`Insights for "${name}":`];
    if (ageRaw.status === "fulfilled") {
      const age = asRecord(ageRaw.value);
      lines.push(age.age !== null && age.age !== undefined ? `- Estimated age: ${asString(age.age)} (based on ${asString(age.count)} people)` : "- Estimated age: unknown");
    }
    if (genderRaw.status === "fulfilled") {
      const gender = asRecord(genderRaw.value);
      const probability = asNumber(gender.probability);
      lines.push(gender.gender ? `- Likely gender: ${asString(gender.gender)}${probability !== null ? ` (${Math.round(probability * 100)}% probability)` : ""}` : "- Likely gender: unknown");
    }
    if (natRaw.status === "fulfilled") {
      const nat = asRecord(natRaw.value);
      const countries = asArray(nat.country).map(asRecord).slice(0, 3)
        .map((c) => `${asString(c.country_id)} (${Math.round((asNumber(c.probability) ?? 0) * 100)}%)`);
      lines.push(countries.length ? `- Likely nationalities: ${countries.join(", ")}` : "- Likely nationalities: unknown");
    }
    if (lines.length === 1) throw new Error("All name-insight services failed; retry later.");
    return lines.join("\n");
  }

  if (name === "open_food_facts") {
    const query = strInput(input, "query");
    if (!query) throw new Error("open_food_facts requires a query.");
    const limit = intInput(input, "limit", 5, 1, 25);
    const parsed = asRecord(await fetchJsonPublic(`https://world.openfoodfacts.org/api/v2/search?search_terms=${encodeURIComponent(query)}&page_size=${limit}&json=1`, { signal }));
    const products = asArray(parsed.products).map(asRecord).filter((p) => asString(p.product_name) || asString(p.generic_name));
    if (!products.length) return `Open Food Facts found no products for "${query}".`;
    return products.map((p, i) => {
      const name = asString(p.product_name) || asString(p.generic_name);
      const meta = [asString(p.brands), asString(p.nutriscore_grade) ? `Nutri-Score ${asString(p.nutriscore_grade).toUpperCase()}` : "", asString(p.quantity)].filter(Boolean).join(" · ");
      return `${i + 1}. ${name}${meta ? `\n${meta}` : ""}`;
    }).join("\n\n");
  }

  if (name === "translate_text") {
    const text = strInput(input, "text");
    if (!text) throw new Error("translate_text requires text.");
    if (text.length > 500) throw new Error("translate_text accepts at most 500 characters per call (the free MyMemory quota is small).");
    const from = strInput(input, "from") || "en";
    const to = strInput(input, "to") || "es";
    const parsed = asRecord(await fetchJsonPublic(`https://api.mymemory.translated.net/get?q=${encodeURIComponent(text)}&langpair=${encodeURIComponent(from)}|${encodeURIComponent(to)}`, { signal }));
    const translated = asString(asRecord(parsed.responseData).translatedText).trim();
    if (!translated) throw new Error("MyMemory returned no translation (daily quota may be exhausted).");
    const quotaNote = asString(parsed.responseDetails).toLowerCase().includes("quota") ? "\n(Note: MyMemory reports the free quota may be exhausted; the text above may be untranslated.)" : "";
    return `"${translated}" (${from} → ${to})${quotaNote}`;
  }

  if (name === "nasa_apod") {
    const date = strInput(input, "date");
    const dateParam = /^\d{4}-\d{2}-\d{2}$/.test(date) ? `&date=${date}` : "";
    const parsed = asRecord(await fetchJsonPublic(`https://api.nasa.gov/planetary/apod?api_key=DEMO_KEY${dateParam}`, { signal }));
    const explanation = asString(parsed.explanation);
    return [
      `${asString(parsed.title)} (${asString(parsed.date)})`,
      asString(parsed.media_type) === "video" ? `Video: ${asString(parsed.url)}` : asString(parsed.url),
      explanation ? explanation.slice(0, 1_200) : "",
    ].filter(Boolean).join("\n");
  }

  throw new Error(`Unknown public API tool: ${name}`);
}
