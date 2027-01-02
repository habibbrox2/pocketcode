/**
 * GitHub trending without any third-party API key or proxy.
 *
 * Two complementary strategies:
 * 1. `parseTrendingHtml` parses github.com/trending pages (the real
 *    trending ranking). Used server-side by the `github_trending` agent
 *    tool, which can fetch HTML freely.
 * 2. `fetchRisingRepos` uses the GitHub Search API (CORS-enabled, so it
 *    works from the browser/WebView) with a `created:>=…​ stars:>…` query
 *    sorted by stars — the closest no-key approximation of "rising" repos
 *    available client-side. Used by the Dashboard panel.
 *
 * Pattern follows OSS trending tools (e.g. Glup3/trendingrepos,
 * huchenme/github-trending-api) but implements it natively instead of
 * depending on their hosted endpoints.
 */

export type TrendingRepo = {
  fullName: string;
  url: string;
  description: string;
  language: string | null;
  stars: number | null;
  forks: number | null;
  starsToday: number | null;
  createdAt: string | null;
};

// --- tiny local HTML text helpers (keeps this lib client-safe) -------------

function decodeEntities(value: string): string {
  const named: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', "#39": "'", apos: "'", nbsp: " " };
  return value.replace(/&(#[xX][0-9a-fA-F]+|#\d+|[a-zA-Z]+);/g, (whole, entity: string) => {
    if (named[entity]) return named[entity];
    const code = entity.startsWith("#x") || entity.startsWith("#X")
      ? Number.parseInt(entity.slice(2), 16)
      : entity.startsWith("#")
        ? Number.parseInt(entity.slice(1), 10)
        : Number.NaN;
    return Number.isFinite(code) ? String.fromCodePoint(code) : whole;
  });
}

function stripTags(html: string): string {
  return decodeEntities(html.replace(/<[^>]+>/g, " ")).replace(/\s+/g, " ").trim();
}

function parseCount(text: string | undefined): number | null {
  if (!text) return null;
  const num = Number(text.replace(/[^\d]/g, ""));
  return Number.isFinite(num) && num > 0 ? num : null;
}

// --- 1. github.com/trending HTML parser (pure; unit-tested) ----------------

export function parseTrendingHtml(html: string, limit = 25): TrendingRepo[] {
  const repos: TrendingRepo[] = [];
  const blocks = html.split(/<article\b/).slice(1);
  for (const block of blocks) {
    if (repos.length >= limit) break;
    const heading = /<h2\b[^>]*>\s*<a\b[^>]*href="(\/[^"#]+)"/.exec(block);
    const fullName = heading?.[1]?.replace(/\s+/g, "").replace(/^\//, "");
    if (!fullName || !/^[\w.-]+\/[\w.-]+$/.test(fullName)) continue;

    const description = /<p\b[^>]*>([\s\S]*?)<\/p>/.exec(block)?.[1];
    const language = /itemprop="programmingLanguage"[^>]*>([^<]+)</.exec(block)?.[1];
    const starsText = /\/stargazers"[^>]*>([\s\S]*?)<\/a>/.exec(block)?.[1];
    const forksText = /\/forks"[^>]*>([\s\S]*?)<\/a>/.exec(block)?.[1];
    const starsTodayText = /([\d,]+)\s+stars?\s+(?:today|this week|this month)/.exec(block)?.[1];

    repos.push({
      fullName,
      url: `https://github.com/${fullName}`,
      description: description ? stripTags(description) : "",
      language: language ? stripTags(language) || null : null,
      stars: parseCount(starsText ? stripTags(starsText) : undefined),
      forks: parseCount(forksText ? stripTags(forksText) : undefined),
      starsToday: parseCount(starsTodayText),
      createdAt: null,
    });
  }
  return repos;
}

// --- 2. Search-API "rising repos" (client-safe) ----------------------------

export type RisingReposOptions = {
  days?: number;
  language?: string;
  minStars?: number;
  perPage?: number;
  now?: Date;
};

/** Search query for recently-created, already-popular repos ("rising"). */
export function risingReposQuery(options: RisingReposOptions = {}): string {
  const days = options.days && options.days > 0 ? options.days : 7;
  const minStars = options.minStars ?? 20;
  const now = options.now ?? new Date();
  const since = new Date(now.getTime() - days * 86_400_000).toISOString().slice(0, 10);
  const language = options.language?.trim();
  return `created:>=${since} stars:>${minStars}${language ? ` language:${language}` : ""}`;
}

export function buildRisingReposUrl(options: RisingReposOptions = {}): string {
  const perPage = Math.min(25, Math.max(1, options.perPage ?? 10));
  const q = encodeURIComponent(risingReposQuery(options));
  return `https://api.github.com/search/repositories?q=${q}&sort=stars&order=desc&per_page=${perPage}`;
}

type SearchItem = {
  full_name?: unknown;
  html_url?: unknown;
  description?: unknown;
  language?: unknown;
  stargazers_count?: unknown;
  forks_count?: unknown;
  created_at?: unknown;
};

const risingCache = new Map<string, TrendingRepo[] | Promise<TrendingRepo[]>>();

function cacheKey(options: RisingReposOptions): string {
  return `${options.days ?? 7}|${options.language ?? ""}|${options.perPage ?? 10}`;
}

/**
 * Fetch rising repos via the CORS-enabled GitHub Search API.
 * Results are cached for the page session (unauthenticated search is
 * rate-limited to 10 requests/minute). Returns [] on any failure so
 * callers can simply hide the panel.
 */
export async function fetchRisingRepos(options: RisingReposOptions = {}): Promise<TrendingRepo[]> {
  const key = cacheKey(options);
  const cached = risingCache.get(key);
  if (cached) return cached;

  const pending = (async (): Promise<TrendingRepo[]> => {
    try {
      const response = await fetch(buildRisingReposUrl(options), {
        headers: { accept: "application/vnd.github+json" },
      });
      if (!response.ok) throw new Error(`GitHub search ${response.status}`);
      const data = (await response.json()) as { items?: SearchItem[] };
      const repos = (data.items ?? [])
        .filter((item) => typeof item.full_name === "string" && typeof item.html_url === "string")
        .map((item) => ({
          fullName: item.full_name as string,
          url: item.html_url as string,
          description: typeof item.description === "string" ? item.description : "",
          language: typeof item.language === "string" ? item.language : null,
          stars: typeof item.stargazers_count === "number" ? item.stargazers_count : null,
          forks: typeof item.forks_count === "number" ? item.forks_count : null,
          starsToday: null,
          createdAt: typeof item.created_at === "string" ? item.created_at : null,
        }));
      risingCache.set(key, repos);
      return repos;
    } catch {
      risingCache.delete(key);
      return [];
    }
  })();

  risingCache.set(key, pending);
  return pending;
}

/** Compact star counts for UI: 999 → "999", 12345 → "12.3K". */
export function formatStarCount(value: number | null | undefined): string {
  if (value === null || value === undefined || !Number.isFinite(value)) return "";
  return new Intl.NumberFormat("en", { notation: "compact", maximumFractionDigits: 1 }).format(value);
}
