import { describe, expect, it } from "vitest";
import { parseTrendingHtml, risingReposQuery, buildRisingReposUrl } from "../src/lib/github-trending";
import { fuzzyFileSearch } from "../src/lib/file-search";
import { PUBLIC_API_TOOLS } from "../src/lib/public-api-tools";

const TRENDING_HTML = `
<article class="Box-row">
  <h2 class="h3 lh-condensed">
    <a href="/shikijs/shiki" data-hovercard-type="repository">shikijs / shiki</a>
  </h2>
  <p class="col-9 color-fg-muted my-1 pr-4">A beautiful yet powerful syntax highlighter</p>
  <div class="f6 color-fg-muted mt-2">
    <span class="d-inline-block mr-3"><span class="repo-language-color"></span><span itemprop="programmingLanguage">TypeScript</span></span>
    <a href="/shikijs/shiki/stargazers" class="Link--muted d-inline-block mr-3"><svg></svg>14,001</a>
    <a href="/shikijs/shiki/forks" class="Link--muted d-inline-block mr-3">512</a>
    <span class="d-inline-block float-sm-right">&#9733; 312 stars today</span>
  </div>
</article>
<article class="Box-row">
  <h2 class="h3 lh-condensed"><a href="/krisk/Fuse">krisk / Fuse</a></h2>
  <p class="col-9 color-fg-muted my-1 pr-4">Lightweight fuzzy-search, in JavaScript</p>
  <div class="f6 color-fg-muted mt-2">
    <a href="/krisk/Fuse/stargazers">20,578</a>
    <a href="/krisk/Fuse/forks">1,100</a>
  </div>
</article>
<article class="Box-row"><h2>not a repo link</h2></article>`;

describe("parseTrendingHtml", () => {
  it("extracts repo, description, language, stars, forks, stars today", () => {
    const repos = parseTrendingHtml(TRENDING_HTML);
    expect(repos).toHaveLength(2);
    expect(repos[0]).toMatchObject({
      fullName: "shikijs/shiki",
      url: "https://github.com/shikijs/shiki",
      language: "TypeScript",
      stars: 14001,
      forks: 512,
      starsToday: 312,
    });
    expect(repos[0].description).toContain("syntax highlighter");
  });

  it("handles missing language and stars-today", () => {
    const repos = parseTrendingHtml(TRENDING_HTML);
    expect(repos[1].fullName).toBe("krisk/Fuse");
    expect(repos[1].language).toBeNull();
    expect(repos[1].starsToday).toBeNull();
    expect(repos[1].stars).toBe(20578);
  });

  it("respects limit and survives junk HTML", () => {
    expect(parseTrendingHtml(TRENDING_HTML, 1)).toHaveLength(1);
    expect(parseTrendingHtml("<html>nothing here</html>")).toEqual([]);
    expect(parseTrendingHtml("")).toEqual([]);
  });
});

describe("risingReposQuery", () => {
  it("builds a created/stars search query", () => {
    const q = risingReposQuery({ now: new Date("2027-01-02T12:00:00Z"), days: 7 });
    expect(q).toBe("created:>=2026-12-26 stars:>20");
  });

  it("appends the language filter and URL-encodes", () => {
    const q = risingReposQuery({ now: new Date("2027-01-02T12:00:00Z"), days: 30, language: "TypeScript" });
    expect(q).toContain("created:>=2026-12-03");
    expect(q).toContain("language:TypeScript");
    expect(buildRisingReposUrl({ language: "TypeScript" })).toContain("api.github.com/search/repositories?q=created%3A");
  });
});

describe("fuzzyFileSearch", () => {
  const files = [
    { path: "src/components/dashboard-view.tsx", content: "export function DashboardView() {}" },
    { path: "src/components/chat-view.tsx", content: "jarvis wake word assistant" },
    { path: "src/lib/agent.ts", content: "export function startAgentRun() {}" },
    { path: "assets/logo.bin", content: "jarvis binary junk" },
  ];
  const contentOf = (file: (typeof files)[number]) => (file.path.endsWith(".bin") ? null : file.content);

  it("finds files despite typos in the path query", () => {
    const results = fuzzyFileSearch(files, "dashbord", contentOf);
    expect(results[0]?.path).toBe("src/components/dashboard-view.tsx");
  });

  it("matches file contents and skips binary content", () => {
    const results = fuzzyFileSearch(files, "jarvis", contentOf);
    expect(results.map((f) => f.path)).toContain("src/components/chat-view.tsx");
    expect(results.map((f) => f.path)).not.toContain("assets/logo.bin");
  });

  it("returns everything for an empty query", () => {
    expect(fuzzyFileSearch(files, "  ", contentOf)).toHaveLength(files.length);
  });
});

describe("GitHub tool pack registration", () => {
  it("registers trending, repo info, readme, and releases tools", () => {
    const names = PUBLIC_API_TOOLS.map((tool) => tool.name);
    expect(names).toContain("github_trending");
    expect(names).toContain("github_repo_info");
    expect(names).toContain("github_readme");
    expect(names).toContain("github_releases");
  });
});
