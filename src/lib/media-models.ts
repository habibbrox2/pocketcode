import type { ProviderConnection } from "./provider";
import type { ProviderProtocol } from "./types";

/**
 * Automatic media-model selection.
 *
 * Image/video/vision work needs a capable model, which is often not the
 * session's chat model (e.g. a text-only coding model, or an Anthropic
 * provider with no images endpoint). These helpers classify model ids and
 * pick a capable model + provider from the configured providers, so the
 * direct "Create image" action and the generate_image / generate_video /
 * analyze_image tools just work when *any* suitable provider is configured
 * (for example Agnes AI at https://apihub.agnes-ai.com/v1, whose
 * agnes-image-*, agnes-video-* and vision models cover all three kinds).
 */

export type MediaKind = "image" | "video" | "vision";

/** Text-to-image model id? (excludes vision-language ids like qwen2.5-vl-*) */
export function isImageGenerationModel(id: string): boolean {
  const m = id.toLowerCase();
  if (!m) return false;
  if (/(^|[-_/])vl($|[-_])/.test(m) && !/image/.test(m)) return false;
  return /image|dall|flux|sdxl|stable[-_ ]?diffusion|imagen|midjourney|recraft|ideogram|seedream|nano-banana|colossus|inpaint/.test(m);
}

/** Text-to-video model id? */
export function isVideoGenerationModel(id: string): boolean {
  const m = id.toLowerCase();
  if (!m) return false;
  return /video|sora|kling|runway|pika|veo|luma|hailuo|minimax.*video|wan.*t2v|t2v/.test(m);
}

/** Vision-capable (image-understanding) model id? Heuristic over common families. */
export function isVisionModel(id: string): boolean {
  const m = id.toLowerCase();
  if (!m) return false;
  return /gpt-4o|gpt-4\.1|gpt-5|gpt-4-turbo|claude-3|claude-4|claude-sonnet|claude-opus|gemini|qwen[^/]*vl|(^|[-_/])vl($|[-_])|vision|llava|pixtral|mistral-large|mistral-medium|kimi|glm-4v|glm-4\.5v|internvl|step-1|agnes-1\.5|agnes-2|agnes-3|llama-3\.2-vision|llama-4|molmo|phi-3-vision|phi-4|ernie-4|spark|hunyuan/.test(m);
}

export function modelMatchesKind(kind: MediaKind, id: string): boolean {
  return kind === "image" ? isImageGenerationModel(id) : kind === "video" ? isVideoGenerationModel(id) : isVisionModel(id);
}

function preferenceScore(kind: MediaKind, id: string): number {
  const m = id.toLowerCase();
  const nums = m.match(/\d+(?:\.\d+)?/g) ?? [];
  let score = nums.reduce((sum, n) => sum + Number.parseFloat(n), 0);
  // Family preference: current flagship generation families first
  // (gpt-image / agnes-image / nano-banana / grok-imagine, verified
  // against official provider docs, December 2026).
  if (kind === "image") {
    if (m.includes("gpt-image-2")) score += 8;
    else if (m.includes("gpt-image")) score += 6;
    if (m.includes("agnes-image")) score += 6;
    if (m.includes("nano-banana")) score += 5;
    if (m.includes("grok-imagine-image")) score += 4;
    if (m.includes("imagen")) score += 3;
    if (m.includes("flux")) score += 3;
    if (m.includes("dall-e")) score += 1;
    if (m.includes("mini") || m.includes("lite")) score -= 0.5;
  }
  if (kind === "video") {
    if (m.includes("agnes-video")) score += 6;
    if (m.includes("grok-imagine-video")) score += 5;
    if (m.includes("veo")) score += 3;
    if (m.includes("sora")) score += 2;
  }
  if (m.includes("flash")) score += 0.5;
  // Retired families sink to the bottom (still usable when they are the
  // only match, e.g. a third-party host that still serves dall-e-3):
  // dall-e-2/3 retired 2026-05, gpt-image-1 shut down 2026-10,
  // gpt-image-1.5 + chatgpt-image-latest shutdown announced 2026-12,
  // Sora Videos API shut down 2026-09, Imagen 1-3 replaced by Nano Banana.
  if (/dall-e-\d|gpt-image-1(?:[.]|-|$)|chatgpt-image-latest|sora-\d/.test(m)) score -= 8;
  if (/imagen-[123](?:[^0-9]|$)/.test(m)) score -= 8;
  if (/(^|[-_])(preview|beta|experimental|legacy|deprecated)([-_]|$)/.test(m)) score -= 2;
  return score;
}

/**
 * Pick the best model for `kind` from a model list: an explicit choice wins
 * when it matches the kind; otherwise the highest-versioned matching model
 * (so agnes-image-2.5-flash beats agnes-image-2.0-flash).
 */
export function pickMediaModel(models: string[], kind: MediaKind, explicit?: string): string | null {
  const cleaned = Array.from(new Set(models.map((m) => m.trim()).filter(Boolean)));
  const wanted = explicit?.trim();
  if (wanted && cleaned.includes(wanted) && modelMatchesKind(kind, wanted)) return wanted;
  if (wanted && modelMatchesKind(kind, wanted)) return wanted;
  const matches = cleaned.filter((m) => modelMatchesKind(kind, m));
  if (!matches.length) return null;
  // Stable sort: score ties keep input order (curated catalogs are preference-ordered).
  matches.sort((a, b) => preferenceScore(kind, b) - preferenceScore(kind, a));
  return matches[0];
}

/**
 * Curated media-model catalogs per provider host, verified against the
 * providers' official documentation (December 2026):
 * - OpenAI (developers.openai.com): gpt-image-2.6/2.5 Sunburst+Flare are
 *   current; gpt-image-1, gpt-image-1.5, dall-e-2/3 are retired/shut down;
 *   the Sora Videos API shut down 2026-09-24, so no OpenAI video entry.
 * - Google (ai.google.dev): Nano Banana family (gemini-nano-banana-3,
 *   gemini-nano-banana-2.1, gemini-3.1-flash-image, gemini-3-pro-image,
 *   gemini-3.1-flash-lite-image, gemini-2.5-flash-image); Imagen shut down.
 * - xAI (docs.grok.com): grok-imagine-image-2.0 current image model;
 *   grok-imagine-video-1.5 / 1.5-lite / grok-imagine-video for video.
 * - Agnes AI (wiki.agnes-ai.com): agnes-image-2.5-flash,
 *   agnes-video-2.5-flash.
 * Catalogs let selection prefer officially-current models even before a
 * live /models fetch; discovery still runs when a host has no catalog.
 */
const HOST_CATALOG: Array<{ hosts: RegExp; image?: string[]; video?: string[] }> = [
  {
    hosts: /agnes-ai\.com/i,
    image: ["agnes-image-2.5-flash", "agnes-image-2.1-flash", "agnes-image-2.0-flash"],
    video: ["agnes-video-2.5-flash", "agnes-video-2.5"],
  },
  {
    hosts: /api\.openai\.com/i,
    image: ["gpt-image-2.6-sunburst", "gpt-image-2.6-flare", "gpt-image-2.5-sunburst", "gpt-image-2.5-flare", "gpt-image-2"],
  },
  {
    hosts: /generativelanguage\.googleapis\.com/i,
    image: ["gemini-nano-banana-3", "gemini-nano-banana-2.1", "gemini-3.1-flash-image", "gemini-3-pro-image", "gemini-3.1-flash-lite-image", "gemini-2.5-flash-image"],
  },
  {
    hosts: /api\.x\.ai|api\.grok\.com/i,
    image: ["grok-imagine-image-2.0", "grok-imagine-image"],
    video: ["grok-imagine-video-1.5", "grok-imagine-video-1.5-lite", "grok-imagine-video"],
  },
];

export function curatedModelsForProvider(kind: MediaKind, baseUrl: string): string[] {
  if (kind === "vision") return [];
  const hit = HOST_CATALOG.find((entry) => entry.hosts.test(baseUrl));
  return hit ? hit[kind] ?? [] : [];
}

/** Well-known media models per provider host, usable without a /models fetch. */
export function knownModelsForProvider(kind: MediaKind, baseUrl: string): string[] {
  return curatedModelsForProvider(kind, baseUrl);
}

/** Default media model when a provider matches but its catalog is unreachable. */
export function defaultMediaModel(kind: MediaKind, baseUrl: string): string | null {
  const known = knownModelsForProvider(kind, baseUrl);
  if (known.length) return known[0];
  if (kind === "image" && /api\.openai\.com/i.test(baseUrl)) return "gpt-image-2.5-flare";
  return null;
}

export type MediaProviderCandidate = {
  id: string;
  name: string;
  protocol: ProviderProtocol;
  baseUrl: string;
  /** The provider's configured chat model. */
  model: string;
  apiKey: string;
};

export type ResolvedMediaConnection = {
  connection: ProviderConnection;
  model: string;
  providerId: string;
  providerName: string;
  /** True when the session provider itself could not serve this kind. */
  switched: boolean;
};

function toConnection(candidate: MediaProviderCandidate, model: string): ProviderConnection {
  return {
    protocol: candidate.protocol,
    baseUrl: candidate.baseUrl,
    model,
    apiKey: candidate.apiKey,
    maxTokens: 4096,
    temperature: 0.2,
  };
}

/**
 * Resolve a (provider, model) able to serve `kind`. Candidates are ordered
 * with the session provider first. Order of preference:
 *  1. explicit model that matches the kind (on the first usable provider)
 *  2. a provider whose configured chat model already matches the kind
 *  3. known models for the provider host (e.g. Agnes image/video models)
 *  4. the provider's live /models list (highest-versioned match)
 *  5. host default (e.g. gpt-image-1 on api.openai.com)
 * Returns null when nothing qualifies; callers fall back to legacy behavior
 * (session provider + default model) so errors stay informative.
 */
export async function resolveMediaConnection(input: {
  kind: MediaKind;
  providers: MediaProviderCandidate[];
  fetchModels: (candidate: MediaProviderCandidate) => Promise<string[]>;
  explicitModel?: string;
  signal?: AbortSignal;
}): Promise<ResolvedMediaConnection | null> {
  const usable = input.providers.filter((p) => input.kind === "vision" || p.protocol === "openai").slice(0, 5);
  if (!usable.length) return null;
  const explicit = input.explicitModel?.trim() || undefined;
  const finish = (candidate: MediaProviderCandidate, model: string): ResolvedMediaConnection => ({
    connection: toConnection(candidate, model),
    model,
    providerId: candidate.id,
    providerName: candidate.name,
    switched: candidate !== usable[0] || model !== usable[0].model,
  });

  if (explicit && modelMatchesKind(input.kind, explicit)) {
    return finish(usable[0], explicit);
  }

  // Pass 2: the main/active model itself, when capable (no switching).
  for (const candidate of usable) {
    if (modelMatchesKind(input.kind, candidate.model)) return finish(candidate, candidate.model);
  }
  // Pass 3: officially-verified curated models for the provider host.
  for (const candidate of usable) {
    const known = pickMediaModel(curatedModelsForProvider(input.kind, candidate.baseUrl), input.kind);
    if (known) return finish(candidate, known);
  }
  // Pass 4: live /models discovery on each provider.
  for (const candidate of usable) {
    if (input.signal?.aborted) return null;
    try {
      const picked = pickMediaModel(await input.fetchModels(candidate), input.kind);
      if (picked) return finish(candidate, picked);
    } catch {
      // Unreachable catalog: try the next provider, then host defaults below.
    }
  }

  for (const candidate of usable) {
    const fallback = defaultMediaModel(input.kind, candidate.baseUrl);
    if (fallback) return finish(candidate, fallback);
  }
  return null;
}

export type ProviderSummaryInput = {
  name: string;
  protocol: ProviderProtocol;
  baseUrl: string;
  /** Configured chat/text model (file/code writing). */
  chatModel: string;
  isSessionProvider: boolean;
  /** Model ids from the live /models catalog, or the curated catalog when the live fetch failed. */
  models: string[];
  modelsSource: "live" | "catalog" | "unavailable";
};

function mediaHostOf(baseUrl: string): string {
  try {
    return new URL(baseUrl).host;
  } catch {
    return baseUrl;
  }
}

/**
 * Format the agent-facing report used by the list_media_models tool: every
 * configured provider with its chat model and classified media-capable
 * models, best-scored first. Pure; the executor gathers the inputs.
 */
export function summarizeProvidersMedia(input: { providers: ProviderSummaryInput[]; kind: MediaKind | "all" }): string {
  const want = (kind: MediaKind) => input.kind === "all" || input.kind === kind;
  const byScore = (kind: MediaKind) => (a: string, b: string) => preferenceScore(kind, b) - preferenceScore(kind, a);
  const lines: string[] = [
    "Configured providers and the models they offer (live catalogs checked just now where reachable):",
  ];
  for (const provider of input.providers) {
    lines.push(`\n${provider.name} (${provider.protocol}, ${mediaHostOf(provider.baseUrl)})${provider.isSessionProvider ? " — session provider" : ""}`);
    lines.push(`  Chat/text for writing files: ${provider.chatModel || "(none configured)"}`);
    if (want("image")) {
      const models = provider.models.filter(isImageGenerationModel).sort(byScore("image")).slice(0, 5);
      lines.push(`  Image generation: ${models.length ? models.join(", ") : "none"}`);
    }
    if (want("video")) {
      const models = provider.models.filter(isVideoGenerationModel).sort(byScore("video")).slice(0, 5);
      lines.push(`  Video generation: ${models.length ? models.join(", ") : "none"}`);
    }
    if (want("vision")) {
      const models = provider.models.filter(isVisionModel).sort(byScore("vision")).slice(0, 5);
      lines.push(`  Vision (image analysis): ${models.length ? models.join(", ") : "none"}`);
    }
    if (provider.modelsSource === "catalog") lines.push("  (model list from the verified provider catalog; live fetch unavailable)");
    else if (provider.modelsSource === "unavailable") lines.push("  (live model list unavailable)");
  }
  lines.push(
    "\nTip: generate_image/generate_video/analyze_image auto-select a capable model when `model` is omitted — pass an exact id from this list to force one. Anthropic-protocol providers cannot generate images/videos (no such endpoint) but their Claude models can analyze images.",
  );
  return lines.join("\n");
}
