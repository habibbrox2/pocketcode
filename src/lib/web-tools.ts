import type { ProviderTool } from "./provider";

export const WEB_TOOLS: ProviderTool[] = [
  {
    name: "web_search",
    description: "Search the public web using DuckDuckGo HTML results. Returns titles, URLs, and snippets; availability depends on the remote service.",
    inputSchema: { type: "object", properties: { query: { type: "string" } }, required: ["query"], additionalProperties: false },
  },
  {
    name: "web_fetch",
    description: "Fetch a public HTTP(S) page and return cleaned, truncated text. Does not execute JavaScript or bypass authentication.",
    inputSchema: { type: "object", properties: { url: { type: "string" } }, required: ["url"], additionalProperties: false },
  },
];

function decode(value: string) {
  const entities: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', "#39": "'", nbsp: " " };
  return value.replace(/&(#39|amp|lt|gt|quot|nbsp);/g, (match, key: string) => entities[key] ?? match).replace(/<[^>]+>/g, "").replace(/\s+/g, " ").trim();
}

async function fetchRemote(url: URL) {
  if (!["http:", "https:"].includes(url.protocol) || url.username || url.password) throw new Error("Only credential-free HTTP(S) URLs are supported.");
  const response = await fetch(url, {
    headers: { "user-agent": "PocketHarness/1.0 (user-enabled research tool)", accept: "text/html,text/plain,application/json" },
    signal: AbortSignal.timeout(20_000),
    redirect: "follow",
    cache: "no-store",
  });
  if (!response.ok) throw new Error(`Remote server returned ${response.status} ${response.statusText}.`);
  const text = await response.text();
  return { text, contentType: response.headers.get("content-type") ?? "", finalUrl: response.url };
}

export async function executeWebTool(name: string, input: Record<string, unknown>) {
  if (name === "web_search") {
    const query = typeof input.query === "string" ? input.query.trim() : "";
    if (!query) throw new Error("web_search requires a non-empty query.");
    const url = new URL("https://html.duckduckgo.com/html/");
    url.searchParams.set("q", query);
    const { text } = await fetchRemote(url);
    const blocks = text.split(/class="result results_links/).slice(1, 9);
    const results = blocks.flatMap((block, index) => {
      const link = block.match(/class="result__a"[^>]*href="([^"]+)"[^>]*>([\s\S]*?)<\/a>/) ?? block.match(/href="([^"]+)"[^>]*class="result__a"[^>]*>([\s\S]*?)<\/a>/);
      if (!link) return [];
      let target = decode(link[1]);
      try {
        const parsed = new URL(target, "https://duckduckgo.com");
        target = parsed.searchParams.get("uddg") ?? parsed.toString();
      } catch { /* Keep the original target. */ }
      const snippet = block.match(/class="result__snippet"[^>]*>([\s\S]*?)<\/(?:a|div)>/)?.[1];
      return [`${index + 1}. ${decode(link[2])}\n${target}\n${snippet ? decode(snippet) : "No snippet returned."}`];
    });
    return results.length ? `DuckDuckGo results for ${query}:\n\n${results.join("\n\n")}` : "No parseable results returned. The search service may have changed its markup or requested a challenge.";
  }
  if (name === "web_fetch") {
    if (typeof input.url !== "string") throw new Error("web_fetch requires a URL.");
    const { text, contentType, finalUrl } = await fetchRemote(new URL(input.url));
    const cleaned = contentType.includes("html")
      ? decode(text.replace(/<script\b[\s\S]*?<\/script>/gi, " ").replace(/<style\b[\s\S]*?<\/style>/gi, " ").replace(/<\/(?:p|div|li|h[1-6]|tr)>/gi, "\n"))
      : text;
    return `URL: ${finalUrl}\nContent-Type: ${contentType}\n\n${cleaned.slice(0, 60_000)}${cleaned.length > 60_000 ? "\n… content truncated …" : ""}`;
  }
  throw new Error(`Unknown web tool: ${name}`);
}
