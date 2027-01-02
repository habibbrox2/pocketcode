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
  if (kind === "image" && (m.includes("gpt-image") || m.includes("agnes-image"))) score += 5;
  if (kind === "video" && m.includes("agnes-video")) score += 5;
  if (m.includes("flash")) score += 0.5;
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
  matches.sort((a, b) => preferenceScore(kind, b) - preferenceScore(kind, a) || a.localeCompare(b));
  return matches[0];
}

/** Well-known media models per provider host, usable without a /models fetch. */
export const KNOWN_MEDIA_MODELS: Record<string, MediaKind[]> = {
  "agnes-ai.com": ["image", "video"],
};

export function knownModelsForProvider(kind: MediaKind, baseUrl: string): string[] {
  if (!/agnes-ai\.com/i.test(baseUrl)) return [];
  if (kind === "image") return ["agnes-image-2.5-flash", "agnes-image-2.1-flash", "agnes-image-2.0-flash"];
  if (kind === "video") return ["agnes-video-2.5-flash", "agnes-video-2.5"];
  return [];
}

/** Default media model when a provider matches but its catalog is unreachable. */
export function defaultMediaModel(kind: MediaKind, baseUrl: string): string | null {
  const known = knownModelsForProvider(kind, baseUrl);
  if (known.length) return known[0];
  if (kind === "image" && /api\.openai\.com/i.test(baseUrl)) return "gpt-image-1";
  if (kind === "image" && /openrouter\.ai/i.test(baseUrl)) return "openai/gpt-5-image-mini";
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

  for (const candidate of usable) {
    if (input.signal?.aborted) return null;
    if (modelMatchesKind(input.kind, candidate.model)) return finish(candidate, candidate.model);
    const known = pickMediaModel(knownModelsForProvider(input.kind, candidate.baseUrl), input.kind);
    if (known) return finish(candidate, known);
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
