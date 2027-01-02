# Free tools: GitHub trending pack + Fuse.js

Round of free, open-source tooling integrated into PocketCode, chosen from
GitHub trending/popular repos (stats checked against the GitHub API on
2027-01-02). Everything is free to use: no API keys, no third-party hosted
endpoints to depend on.

## What shipped

| Tool | Where | What it does |
| --- | --- | --- |
| `github_trending` (agent tool) | `src/lib/public-api-tools.ts` + `src/lib/github-trending.ts` | Today's/this week's trending repos from github.com/trending (optional language + daily/weekly/monthly), parsed natively. Stars, forks, language, "stars today". |
| `github_repo_info` (agent tool) | same pack | One repo's full detail: stars/forks/issues, license (SPDX), topics, languages-dates, homepage, default branch, fork/archived flags. |
| `github_readme` (agent tool) | same pack | A repo's README as text (base64-decoded, truncated) so the agent can judge fit and install steps. |
| `github_releases` (agent tool) | same pack | Latest releases with tags, dates, prerelease flags and total download counts — find the current version to install. |
| Dashboard "Trending on GitHub" | `dashboard-view.tsx` + `fetchRisingRepos` | New repos rising in the last 7 days via the CORS-enabled GitHub Search API (`created:>=… stars:>20`, sorted by stars), cached per session; hides itself offline or when rate-limited. |
| **Fuse.js** (npm `fuse.js` 7.5.0) | `src/lib/file-search.ts`, Files view | Fuzzy file search: typo-tolerant path ranking ("dashbord" → dashboard-view.tsx) with content matches appended; binary files excluded from content search. |

All four agent tools ride the existing public-API pack gates (network
egress + web search enabled, Fast/Reasoning modes) and the SSRF-guarded
fetchers. Unauthenticated GitHub API limits apply (60 req/h core,
10 search/min); the Dashboard caches its query for the session.

## Research notes (GitHub API, 2027-01-02)

| Repo | ★ | License | Verdict |
| --- | --- | --- | --- |
| krisk/Fuse (npm: fuse.js) | 20,578 | Apache-2.0 | **Adopted** — tiny, mature fuzzy search; installed via npm. |
| public-apis/public-apis | 507,847 | MIT | Already the source catalog of the existing 24-tool public-API pack; extended here with the GitHub tools. |
| Glup3/trendingrepos | 151 | MIT | Active (pushed 2026-03) star-diff ranking app; pattern adopted natively instead of depending on an external service. |
| huchenme/github-trending-api | 842 | MIT | Unmaintained since 2023 — not depended on. |
| ecrmnn/trending-github | 66 | MIT | Simple trending API, stale since 2023 — not depended on. |
| shikijs/shiki | 14,001 | MIT | **Evaluated, skipped** — excellent highlighter but WASM/regex-engine weight is a poor fit for the mobile WebView bundle; the built-in tokenizer stays. |

## Try it

- Dashboard → **Trending on GitHub · new this week** → tap a repo.
- Chat (Fast mode): *"What is trending on GitHub in TypeScript today?
  Check the top repo's README and latest release."*
- Files tab: search `dashbord` or `chatveiw` — near-miss paths still rank first.
