import { and, eq } from "drizzle-orm";
import { db } from "@/db";
import { projectFiles, providers } from "@/db/schema";
import { decryptSecret } from "./secrets";
import { fetchProviderModels } from "./provider-models";
import { callProvider, type ProviderConnection, type ProviderTool } from "./provider";
import type { AttachmentDTO } from "./types";
import { curatedModelsForProvider, isImageGenerationModel, isVideoGenerationModel, knownModelsForProvider, summarizeProvidersMedia, type MediaKind } from "./media-models";
import { createPdfBytes, extractPdfText } from "./pdf";
import { assertFetchableUrl, fetchOutbound, fetchOutboundDetailed, privateOutboundAllowed, signalWithTimeout } from "./url-security";

/**
 * Media and PDF tools. Read-only tools (analyze_image, ocr_image, read_pdf)
 * run through the configured provider's vision/manually parsed paths;
 * mutating tools (generate_image, create_pdf) go through the normal human
 * approval flow and store binary payloads as `base64:`-prefixed file
 * content so the text-file store stays uniform. The Files view renders
 * those prefixes as previews/downloads instead of editable text.
 */

export const MEDIA_READ_TOOLS: ProviderTool[] = [
  {
    name: "list_media_models",
    description:
      "Verify which models the user's connected providers offer for image generation, video generation, image analysis (vision), and chat/file writing. Call this yourself before creating images or videos, or analyzing an image, when you are unsure which provider/model supports it — then pass an exact model id from the result to generate_image/generate_video/analyze_image (or omit `model` to auto-select). Read-only; checks each provider's live model catalog (falling back to a verified catalog).",
    inputSchema: {
      type: "object",
      properties: {
        kind: { type: "string", enum: ["image", "video", "vision", "all"], description: "Limit the report to one capability; default all" },
      },
      additionalProperties: false,
    },
  },
  {
    name: "analyze_image",
    description:
      "Analyze an image with the configured vision model and answer a question about it, or describe it in detail. Source: a project file path (image files saved by generate_image or uploads) or a public image URL. Provide exactly one of path/url.",
    inputSchema: {
      type: "object",
      properties: {
        path: { type: "string" },
        url: { type: "string" },
        question: { type: "string" },
      },
      additionalProperties: false,
    },
  },
  {
    name: "ocr_image",
    description:
      "Extract all readable text from an image (screenshot, photo of a document, scanned page) using the configured vision model. Returns a faithful transcription preserving line breaks. Source: project file path or public image URL; provide exactly one.",
    inputSchema: {
      type: "object",
      properties: {
        path: { type: "string" },
        url: { type: "string" },
        language: { type: "string", description: "Optional language hint for the text, e.g. en or bn" },
      },
      additionalProperties: false,
    },
  },
];

export const MEDIA_MUTATION_TOOLS: ProviderTool[] = [
  {
    name: "generate_image",
    description:
      "Generate an image with an OpenAI-compatible provider's image model and save it into the project (default assets/generated-<slug>.png). Requires approval before any API call is made. Unsure which provider/model supports images? Call list_media_models first; otherwise a capable model is auto-selected (e.g. gpt-image-2.5-flare, agnes-image-2.5-flash).",
    inputSchema: {
      type: "object",
      properties: {
        prompt: { type: "string" },
        path: { type: "string", description: "Destination project path, e.g. assets/hero.png" },
        model: { type: "string", description: "Image model override (auto-selected from your configured providers when omitted)" },
        size: { type: "string", enum: ["1024x1024", "1024x1792", "1792x1024"], description: "Output size, default 1024x1024" },
      },
      required: ["prompt"],
      additionalProperties: false,
    },
  },
  {
    name: "generate_video",
    description:
      "Generate a short video with an OpenAI-compatible provider's video model and save it into the project (default assets/generated-<slug>.mp4). Takes up to a few minutes; requires approval before any API call is made. Unsure which provider/model supports video? Call list_media_models first; otherwise a capable model is auto-selected (e.g. Agnes AI agnes-video-2.5-flash).",
    inputSchema: {
      type: "object",
      properties: {
        prompt: { type: "string" },
        path: { type: "string", description: "Destination project path, e.g. assets/clip.mp4" },
        model: { type: "string", description: "Video model override, e.g. agnes-video-2.5-flash (auto-selected when omitted)" },
        seconds: { type: "string", enum: ["4", "5", "10"], description: "Clip length in seconds, default 5" },
        aspect_ratio: { type: "string", enum: ["16:9", "9:16", "1:1", "3:4", "4:3", "21:9"], description: "Aspect ratio, default 16:9" },
      },
      required: ["prompt"],
      additionalProperties: false,
    },
  },
];

export const PDF_READ_TOOLS: ProviderTool[] = [
  {
    name: "read_pdf",
    description:
      "Extract text from a PDF: a project file saved by create_pdf (.pdf with base64: content) or a public PDF URL. Returns page-by-page text (capped). Scanned/image-only PDFs without a text layer return little or no text; use ocr_image on rendered pages for those.",
    inputSchema: {
      type: "object",
      properties: {
        path: { type: "string" },
        url: { type: "string" },
        maxPages: { type: "integer", minimum: 1, maximum: 20 },
      },
      additionalProperties: false,
    },
  },
];

export const PDF_MUTATION_TOOLS: ProviderTool[] = [
  {
    name: "create_pdf",
    description:
      "Create a real PDF file in the project from plain text/markdown-ish content (headings from # lines are kept as text lines). Requires approval. To revise an existing PDF, read_pdf it first, then create_pdf a replacement at the same path. ASCII text only — non-ASCII characters are replaced.",
    inputSchema: {
      type: "object",
      properties: {
        content: { type: "string" },
        path: { type: "string", description: "Destination .pdf path, default docs/<slug>.pdf" },
        title: { type: "string" },
      },
      required: ["content"],
      additionalProperties: false,
    },
  },
];

export const MEDIA_MUTATING_TOOL_NAMES = new Set(["generate_image", "generate_video", "create_pdf"]);

const MAX_IMAGE_BYTES = 4_000_000;
const MAX_PDF_BYTES = 20_000_000;
const MAX_STORED_BASE64_CHARS = 4_000_000;

function cleanMediaPath(value: unknown): string {
  const path = typeof value === "string" ? value.trim().replace(/\\/g, "/").replace(/^\.\//, "") : "";
  if (!path || path.startsWith("/") || path.split("/").includes("..") || path.includes("\u0000")) {
    throw new Error("Paths must stay inside the project root.");
  }
  if (path.length > 240) throw new Error("File path is too long.");
  return path;
}

function slugify(value: string): string {
  return value.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 40) || "document";
}

/** Destination path for a media mutation, honoring an explicit input path. */
export function defaultMediaPath(name: string, input: Record<string, unknown>): string {
  if (typeof input.path === "string" && input.path.trim()) return cleanMediaPath(input.path);
  if (name === "generate_image") {
    const prompt = typeof input.prompt === "string" ? input.prompt : "image";
    return `assets/generated-${slugify(prompt)}.png`;
  }
  if (name === "generate_video") {
    const prompt = typeof input.prompt === "string" ? input.prompt : "video";
    return `assets/generated-${slugify(prompt)}.mp4`;
  }
  const title = typeof input.title === "string" && input.title.trim() ? input.title : "document";
  return `docs/${slugify(title)}.pdf`;
}

async function oneProjectFile(projectId: string, path: string) {
  const [file] = await db
    .select()
    .from(projectFiles)
    .where(and(eq(projectFiles.projectId, projectId), eq(projectFiles.path, path)))
    .limit(1);
  return file ?? null;
}

function mimeForPath(path: string): string {
  const ext = path.split(".").pop()?.toLowerCase() ?? "";
  return ({ png: "image/png", jpg: "image/jpeg", jpeg: "image/jpeg", webp: "image/webp", gif: "image/gif" } as Record<string, string>)[ext] ?? "image/png";
}

/** Decode stored file content that may be base64:-prefixed, a data URL, or raw base64. */
function decodeStoredBinary(content: string, path: string): { bytes: Buffer; mime: string } {
  let data = content.trim();
  let mime = mimeForPath(path);
  const dataUrl = data.match(/^data:([^;,]+)(?:;[^,]*)?;base64,([\s\S]*)$/);
  if (dataUrl) {
    mime = dataUrl[1] || mime;
    data = dataUrl[2];
  } else if (data.startsWith("base64:")) {
    data = data.slice("base64:".length);
  }
  data = data.replace(/\s+/g, "");
  if (!data || !/^[A-Za-z0-9+/]+={0,2}$/.test(data)) {
    throw new Error(`${path} does not contain decodable binary content. Save images/PDFs with generate_image/create_pdf or upload them as attachments.`);
  }
  const bytes = Buffer.from(data, "base64");
  if (bytes.length > MAX_IMAGE_BYTES * 2) throw new Error(`${path} is too large to process (${bytes.length} bytes).`);
  return { bytes, mime };
}

function sniffImageMime(bytes: Buffer): string | null {
  if (bytes.length >= 8 && bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47) return "image/png";
  if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return "image/jpeg";
  if (bytes.length >= 6 && bytes.toString("latin1", 0, 4) === "RIFF" && bytes.toString("latin1", 8, 12) === "WEBP") return "image/webp";
  if (bytes.length >= 6 && bytes.toString("latin1", 0, 6).startsWith("GIF")) return "image/gif";
  return null;
}

async function fetchBinaryUrl(rawUrl: string, signal: AbortSignal | undefined, kind: "image" | "pdf" | "video"): Promise<Buffer> {
  const url = assertFetchableUrl(rawUrl);
  const timeout = kind === "image" ? 30_000 : kind === "video" ? 120_000 : 45_000;
  const cap = kind === "image" ? MAX_IMAGE_BYTES : kind === "video" ? 2_900_000 : MAX_PDF_BYTES;
  const { signal: combined, cleanup } = signalWithTimeout(signal, timeout);
  try {
    const { response } = await fetchOutboundDetailed(url, { signal: combined, cache: "no-store" }, { maxRedirects: 5 });
    if (!response.ok) throw new Error(`Remote server returned ${response.status} for ${rawUrl}.`);
    const declared = Number(response.headers.get("content-length") ?? "");
    if (Number.isFinite(declared) && declared > cap) throw new Error(`Remote ${kind} is too large (${declared} bytes).`);
    const bytes = Buffer.from(await response.arrayBuffer());
    if (bytes.length > cap) throw new Error(`Remote ${kind} is too large (${bytes.length} bytes).`);
    const contentType = (response.headers.get("content-type") ?? "").toLowerCase();
    if (kind === "image" && !contentType.includes("image/") && !sniffImageMime(bytes)) {
      throw new Error("That URL did not return an image.");
    }
    if (kind === "pdf" && !contentType.includes("pdf") && bytes.toString("latin1", 0, 5) !== "%PDF-") {
      throw new Error("That URL did not return a PDF.");
    }
    if (kind === "video") {
      const isMp4 = bytes.length >= 8 && bytes[4] === 0x66 && bytes[5] === 0x74 && bytes[6] === 0x79 && bytes[7] === 0x70;
      const isWebm = bytes.length >= 4 && bytes[0] === 0x1a && bytes[1] === 0x45 && bytes[2] === 0xdf && bytes[3] === 0xa3;
      if (!contentType.includes("video/") && !isMp4 && !isWebm) {
        throw new Error("That URL did not return a video.");
      }
    }
    return bytes;
  } finally {
    cleanup();
  }
}

type ImageSource = { dataB64: string; mime: string; label: string };

async function resolveImageSource(projectId: string, input: Record<string, unknown>, signal?: AbortSignal): Promise<ImageSource> {
  const hasPath = typeof input.path === "string" && input.path.trim();
  const hasUrl = typeof input.url === "string" && input.url.trim();
  if (hasPath === hasUrl) throw new Error("Provide exactly one of path or url.");
  if (hasPath) {
    const path = cleanMediaPath(input.path);
    const file = await oneProjectFile(projectId, path);
    if (!file) throw new Error(`File not found: ${path}`);
    const { bytes, mime } = decodeStoredBinary(file.content, path);
    return { dataB64: bytes.toString("base64"), mime, label: path };
  }
  const url = (input.url as string).trim();
  const bytes = await fetchBinaryUrl(url, signal, "image");
  return { dataB64: bytes.toString("base64"), mime: sniffImageMime(bytes) ?? "image/png", label: url };
}

async function callVision(connection: ProviderConnection, prompt: string, images: ImageSource[], signal?: AbortSignal): Promise<string> {
  const content: unknown[] = [{ type: "text", text: prompt }];
  for (const image of images) {
    if (connection.protocol === "anthropic") {
      content.push({ type: "image", source: { type: "base64", media_type: image.mime, data: image.dataB64 } });
    } else {
      content.push({ type: "image_url", image_url: { url: `data:${image.mime};base64,${image.dataB64}` } });
    }
  }
  const reply = await callProvider(connection, {
    system: "You are a precise vision assistant. Answer from the image itself; say plainly when something is not readable.",
    messages: [{ role: "user", content }],
    maxTokens: 2500,
    signal,
  });
  return reply.text.trim() || "(The vision model returned no text.)";
}

export type MediaToolContext = { connection: ProviderConnection; signal?: AbortSignal; providerId?: string };

/**
 * list_media_models: let the agent verify, from the live catalogs of every
 * configured provider, which models can generate images/videos, analyze
 * images, or write files — so it can pick (or pass) the right model itself.
 */
async function runListMediaModels(input: Record<string, unknown>, context: MediaToolContext): Promise<string> {
  const kindRaw = typeof input.kind === "string" ? input.kind : "all";
  const kind = (["image", "video", "vision", "all"].includes(kindRaw) ? kindRaw : "all") as MediaKind | "all";
  const rows = await db.select().from(providers);
  const summaries = await Promise.all(rows.map(async (row) => {
    const protocol = row.protocol === "anthropic" ? ("anthropic" as const) : ("openai" as const);
    let models: string[] = [];
    let modelsSource: "live" | "catalog" | "unavailable" = "unavailable";
    try {
      models = await fetchProviderModels({ protocol, baseUrl: row.baseUrl, apiKey: decryptSecret(row.apiKeyEncrypted) });
      if (models.length) modelsSource = "live";
    } catch {
      models = [];
    }
    if (!models.length) {
      const catalog = [...curatedModelsForProvider("image", row.baseUrl), ...curatedModelsForProvider("video", row.baseUrl)];
      models = Array.from(new Set([...catalog, row.model].map((m) => m?.trim()).filter(Boolean) as string[]));
      modelsSource = catalog.length ? "catalog" : "unavailable";
    } else if (row.model && !models.includes(row.model)) {
      models = [...models, row.model];
    }
    return {
      name: row.name,
      protocol,
      baseUrl: row.baseUrl,
      chatModel: row.model,
      isSessionProvider: row.id === context.providerId,
      models,
      modelsSource,
    };
  }));
  if (!summaries.length) {
    return "No providers are configured. Ask the user to add one in Settings — an OpenAI-compatible provider with image/video models (e.g. Agnes AI) enables media generation.";
  }
  return summarizeProvidersMedia({ providers: summaries, kind });
}

export async function executeMediaReadTool(
  projectId: string,
  name: string,
  input: Record<string, unknown>,
  context: MediaToolContext,
): Promise<string> {
  if (name === "list_media_models") {
    return runListMediaModels(input, context);
  }
  if (name === "analyze_image" || name === "ocr_image") {
    const image = await resolveImageSource(projectId, input, context.signal);
    if (name === "ocr_image") {
      const language = typeof input.language === "string" && input.language.trim() ? input.language.trim() : null;
      const prompt = `Transcribe ALL text visible in this image (${image.label}) verbatim${language ? ` (expected language: ${language})` : ""}. Preserve line breaks and reading order. Output only the transcription, with no commentary. Mark illegible runs as [illegible].`;
      return await callVision(context.connection, prompt, [image], context.signal);
    }
    const question = typeof input.question === "string" && input.question.trim()
      ? input.question.trim().slice(0, 1000)
      : "Describe this image in detail: what it shows, any text, objects, layout, and notable details.";
    return await callVision(context.connection, `Image source: ${image.label}\nQuestion: ${question}`, [image], context.signal);
  }
  if (name === "read_pdf") {
    const hasPath = typeof input.path === "string" && input.path.trim();
    const hasUrl = typeof input.url === "string" && input.url.trim();
    if (hasPath === hasUrl) throw new Error("Provide exactly one of path or url.");
    let bytes: Buffer;
    let label: string;
    if (hasPath) {
      const path = cleanMediaPath(input.path);
      const file = await oneProjectFile(projectId, path);
      if (!file) throw new Error(`File not found: ${path}`);
      bytes = decodeStoredBinary(file.content, path).bytes;
      label = path;
    } else {
      label = (input.url as string).trim();
      bytes = await fetchBinaryUrl(label, context.signal, "pdf");
    }
    const maxPages = typeof input.maxPages === "number" && Number.isFinite(input.maxPages)
      ? Math.min(20, Math.max(1, Math.floor(input.maxPages)))
      : 10;
    const extracted = await extractPdfText(new Uint8Array(bytes), maxPages);
    const hasText = extracted.text.replace(/--- Page \d+ ---/g, "").trim().length > 0
      && !extracted.text.includes("(no extractable text on this page)") || extracted.text.trim().length > 200;
    const note = hasText
      ? ""
      : "\n\nNote: little or no text layer was found. This looks like a scanned/image PDF; render pages to images and use ocr_image for those.";
    return `PDF: ${label}\nPages: ${extracted.pages}${extracted.truncated ? " (output truncated)" : ""}\n\n${extracted.text}${note}`;
  }
  throw new Error(`Unknown media tool: ${name}`);
}

/** Human-readable approval preview for generate_image / create_pdf (never includes base64). */
export async function previewMediaMutation(
  projectId: string,
  name: string,
  input: Record<string, unknown>,
): Promise<{ path: string; before: string | null; after: string; diff: string }> {
  const path = defaultMediaPath(name, input);
  const existing = await oneProjectFile(projectId, path);
  const before = existing ? (existing.content.startsWith("base64:") ? `[binary content, ${existing.content.length} chars]` : existing.content) : null;
  let after: string;
  if (name === "generate_image") {
    const prompt = typeof input.prompt === "string" ? input.prompt.trim() : "";
    if (!prompt) throw new Error("generate_image requires a prompt.");
    after = `Generate an image (${typeof input.model === "string" && input.model.trim() ? input.model.trim() : "auto-selected image model"}) and save it to ${path}:\n\n${prompt.slice(0, 2000)}`;
  } else if (name === "generate_video") {
    const prompt = typeof input.prompt === "string" ? input.prompt.trim() : "";
    if (!prompt) throw new Error("generate_video requires a prompt.");
    after = `Generate a video (${typeof input.model === "string" && input.model.trim() ? input.model.trim() : "auto-selected video model"}) and save it to ${path}:\n\n${prompt.slice(0, 2000)}`;
  } else {
    const content = typeof input.content === "string" ? input.content : "";
    if (!content.trim()) throw new Error("create_pdf requires non-empty content.");
    if (content.length > 60_000) throw new Error("Keep PDF content under 60,000 characters per call.");
    const title = typeof input.title === "string" && input.title.trim() ? input.title.trim() : undefined;
    after = `Create a PDF at ${path}${title ? ` titled "${title}"` : ""} from this text:\n\n${content.slice(0, 4000)}`;
  }
  return {
    path,
    before,
    after,
    diff: `${before === null ? "Create" : "Replace"} ${path}\n\n${after}`,
  };
}

/** Persist a base64 binary payload as a project file (used for generated images). */
export async function upsertBinaryFile(projectId: string, path: string, dataB64: string): Promise<void> {
  const content = `base64:${dataB64}`;
  if (content.length > MAX_STORED_BASE64_CHARS) throw new Error("Generated file is too large to store in the project (over ~3 MB encoded).");
  const existing = await oneProjectFile(projectId, path);
  if (existing) {
    await db.update(projectFiles).set({ content, updatedAt: new Date() }).where(eq(projectFiles.id, existing.id));
  } else {
    await db.insert(projectFiles).values({ projectId, path, content });
  }
}

export const IMAGE_SIZES = ["1024x1024", "1024x1792", "1792x1024"] as const;
export type ImageSize = (typeof IMAGE_SIZES)[number];

export type GeneratedImage = { dataB64: string; mime: string; model: string; size: ImageSize };

/** Human-readable name for a generated image attachment (slug from the prompt). */
export function generatedImageName(prompt: string, mime: string): string {
  const ext = mime === "image/jpeg" ? "jpg" : mime === "image/gif" ? "gif" : mime === "image/webp" ? "webp" : "png";
  const slug = prompt
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 40);
  return `generated-${slug || "image"}.${ext}`;
}

/** Sniff an image mime type from its leading bytes (providers don't always say); defaults to PNG. */
export function sniffGeneratedImageMime(bytes: Uint8Array): string {
  if (bytes.length >= 8 && bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47) return "image/png";
  if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return "image/jpeg";
  if (
    bytes.length >= 6 &&
    bytes[0] === 0x47 && bytes[1] === 0x49 && bytes[2] === 0x46 && bytes[3] === 0x38 &&
    (bytes[4] === 0x37 || bytes[4] === 0x39) && bytes[5] === 0x61
  ) return "image/gif";
  if (
    bytes.length >= 12 &&
    bytes[0] === 0x52 && bytes[1] === 0x49 && bytes[2] === 0x46 && bytes[3] === 0x46 &&
    bytes[8] === 0x57 && bytes[9] === 0x45 && bytes[10] === 0x42 && bytes[11] === 0x50
  ) return "image/webp";
  return "image/png";
}

/** Extract the first image (base64 or URL) from an images-API response. Pure; unit-tested. */
export function parseImageGenerationResponse(parsed: unknown): { b64_json: string } | { url: string } {
  const data = parsed !== null && typeof parsed === "object" ? (parsed as { data?: unknown }).data : undefined;
  const first = Array.isArray(data) ? data[0] : undefined;
  const record = first !== null && typeof first === "object" ? (first as Record<string, unknown>) : {};
  if (typeof record.b64_json === "string" && record.b64_json) return { b64_json: record.b64_json };
  if (typeof record.url === "string" && record.url) return { url: record.url };
  throw new Error("Image generation returned no image data.");
}

/**
 * Call an OpenAI-compatible provider's images endpoint and return the image
 * as base64 + mime. Shared by the generate_image agent tool and the chat
 * UI's dedicated "Generate image" action (/api/images/generate).
 */
export async function generateProviderImage(
  connection: ProviderConnection,
  input: { prompt: string; model?: string; size?: string },
  signal?: AbortSignal,
): Promise<GeneratedImage> {
  if (connection.protocol !== "openai") {
    throw new Error("Image generation requires an OpenAI-compatible provider (Anthropic Messages API has no image endpoint). Switch the provider or use analyze_image/ocr_image instead.");
  }
  const prompt = input.prompt.trim().slice(0, 2000);
  if (!prompt) throw new Error("generate_image requires a prompt.");
  const model = input.model && /^[A-Za-z0-9._-]{1,80}$/.test(input.model.trim())
    ? input.model.trim()
    : isImageGenerationModel(connection.model)
      ? connection.model
      : "gpt-image-2.5-flare";
  const size = (IMAGE_SIZES as readonly string[]).includes(input.size ?? "") ? (input.size as ImageSize) : "1024x1024";
  const endpoint = `${connection.baseUrl.replace(/\/+$/, "")}/images/generations`;
  const { signal: combined, cleanup } = signalWithTimeout(signal, 120_000);
  let response: Response;
  try {
    response = await fetchOutbound(endpoint, {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${connection.apiKey}` },
      body: JSON.stringify({ model, prompt, size, n: 1 }),
      signal: combined,
      cache: "no-store",
    }, { allowPrivate: privateOutboundAllowed("provider"), label: "Image generation endpoint" });
  } finally {
    cleanup();
  }
  const text = await response.text();
  if (!response.ok) throw new Error(`Image generation failed with HTTP ${response.status}: ${text.slice(0, 400)}`);
  let parsed: unknown;
  try {
    parsed = JSON.parse(text) as unknown;
  } catch {
    throw new Error("Image generation returned an unreadable response.");
  }
  const result = parseImageGenerationResponse(parsed);
  if ("b64_json" in result) {
    const head = Buffer.from(result.b64_json.slice(0, 80), "base64");
    return { dataB64: result.b64_json, mime: sniffGeneratedImageMime(head), model, size };
  }
  const bytes = await fetchBinaryUrl(result.url, signal, "image");
  return { dataB64: bytes.toString("base64"), mime: sniffGeneratedImageMime(bytes), model, size };
}

export type GeneratedVideo = { url: string; model: string };

/** Pure: normalize a Videos-API task payload (create-task or poll response). */
export function parseVideoTask(parsed: unknown): { id: string | null; videoId: string | null; status: string | null; url: string | null; error: string | null } {
  const record = parsed !== null && typeof parsed === "object" ? (parsed as Record<string, unknown>) : {};
  const str = (value: unknown): string | null => (typeof value === "string" && value ? value : null);
  const errorRaw = record.error;
  const error =
    typeof errorRaw === "string"
      ? errorRaw || null
      : errorRaw !== null && typeof errorRaw === "object"
        ? str((errorRaw as Record<string, unknown>).message)
        : str(record.message);
  const videoRecord = record.video !== null && typeof record.video === "object" ? (record.video as Record<string, unknown>) : {};
  return {
    id: str(record.id) ?? str(record.task_id) ?? str(record.request_id),
    videoId: str(record.video_id),
    status: str(record.status),
    url: str(record.url) ?? str(videoRecord.url),
    error,
  };
}

const VIDEO_POLL_TIMEOUT_MS = 240_000;
const VIDEO_POLL_INTERVAL_MS = 3_000;

/**
 * Call an OpenAI-compatible provider's Videos API (e.g. Agnes AI
 * POST /v1/videos + GET /agnesapi poll, or Sora-style GET /videos/{id})
 * and wait for the finished clip's URL.
 */
export async function generateProviderVideo(
  connection: ProviderConnection,
  input: { prompt: string; model?: string; seconds?: string; aspectRatio?: string },
  signal?: AbortSignal,
): Promise<GeneratedVideo> {
  if (connection.protocol !== "openai") {
    throw new Error("Video generation requires an OpenAI-compatible provider (Anthropic Messages API has no video endpoint).");
  }
  const prompt = input.prompt.trim().slice(0, 2000);
  if (!prompt) throw new Error("generate_video requires a prompt.");
  const known = knownModelsForProvider("video", connection.baseUrl);
  const model =
    input.model && /^[A-Za-z0-9._-]{1,80}$/.test(input.model.trim())
      ? input.model.trim()
      : isVideoGenerationModel(connection.model)
        ? connection.model
        : known[0];
  if (!model) {
    throw new Error("No video generation model is available. Add an OpenAI-compatible provider with a video model (e.g. Agnes AI agnes-video-2.5-flash) in Settings, or pass a model explicitly.");
  }
  const seconds = ["4", "5", "10"].includes(input.seconds ?? "") ? (input.seconds as string) : "5";
  const aspectRatio = ["16:9", "9:16", "1:1", "3:4", "4:3", "21:9"].includes(input.aspectRatio ?? "") ? (input.aspectRatio as string) : "16:9";
  const base = connection.baseUrl.replace(/\/+$/, "");
  const isAgnes = /agnes-ai\.com/i.test(base);
  const isXai = /api\.x\.ai|api\.grok\.com/i.test(base);
  const headers = { "content-type": "application/json", authorization: `Bearer ${connection.apiKey}` };

  const createSignal = signalWithTimeout(signal, 120_000);
  let createResponse: Response;
  try {
    createResponse = await fetchOutbound(isXai ? `${base}/videos/generations` : `${base}/videos`, {
      method: "POST",
      headers,
      body: isXai
        ? JSON.stringify({ model, prompt, duration: Number(seconds) })
        : JSON.stringify({ model, prompt, seconds, mode: "text", aspect_ratio: aspectRatio, ...(isAgnes ? { size: "720P" } : {}) }),
      signal: createSignal.signal,
      cache: "no-store",
    }, { allowPrivate: privateOutboundAllowed("provider"), label: "Video generation endpoint" });
  } finally {
    createSignal.cleanup();
  }
  const createText = await createResponse.text();
  if (!createResponse.ok) throw new Error(`Video generation failed with HTTP ${createResponse.status}: ${createText.slice(0, 400)}`);
  let created: ReturnType<typeof parseVideoTask>;
  try {
    created = parseVideoTask(JSON.parse(createText) as unknown);
  } catch {
    throw new Error("Video generation returned an unreadable response.");
  }
  if (created.status === "completed" && created.url) return { url: created.url, model };
  if (created.status === "failed") throw new Error(created.error ?? "Video generation failed.");
  const taskId = created.id ?? created.videoId;
  if (!taskId) throw new Error("Video generation returned no task id to poll.");

  let origin = base;
  try {
    origin = new URL(base).origin;
  } catch {
    // Keep the raw base; the poll URL below is then best-effort.
  }
  const pollUrl = isAgnes
    ? `${origin}/agnesapi?video_id=${encodeURIComponent(created.videoId ?? taskId)}&model_name=${encodeURIComponent(model)}`
    : `${base}/videos/${encodeURIComponent(taskId)}`;
  const deadline = Date.now() + VIDEO_POLL_TIMEOUT_MS;
  let lastStatus = created.status ?? "unknown";
  while (Date.now() < deadline) {
    if (signal?.aborted) throw new Error("Video generation cancelled.");
    await new Promise((resolve) => setTimeout(resolve, VIDEO_POLL_INTERVAL_MS));
    if (signal?.aborted) throw new Error("Video generation cancelled.");
    const poll = signalWithTimeout(signal, 30_000);
    let pollResponse: Response;
    try {
      pollResponse = await fetchOutbound(pollUrl, { headers, signal: poll.signal, cache: "no-store" }, { allowPrivate: privateOutboundAllowed("provider"), label: "Video status endpoint" });
    } catch {
      poll.cleanup();
      continue;
    }
    poll.cleanup();
    if (!pollResponse.ok) continue;
    let task: ReturnType<typeof parseVideoTask>;
    try {
      task = parseVideoTask(JSON.parse(await pollResponse.text()) as unknown);
    } catch {
      continue;
    }
    lastStatus = task.status ?? lastStatus;
    if (task.status === "completed") {
      if (!task.url) throw new Error("Video generation completed without a video URL.");
      return { url: task.url, model };
    }
    if (task.status === "failed") throw new Error(task.error ?? "Video generation failed.");
  }
  throw new Error(`Video generation timed out after 4 minutes (last status: ${lastStatus}). The provider may still finish the task; try again later.`);
}

/** Execute an approved generate_image/create_pdf: calls the provider/filesystem and stores the result. */
export async function commitMediaMutation(
  projectId: string,
  name: string,
  input: Record<string, unknown>,
  context: MediaToolContext,
): Promise<{ text: string; media?: AttachmentDTO }> {
  const path = defaultMediaPath(name, input);
  if (name === "create_pdf") {
    const content = typeof input.content === "string" ? input.content : "";
    if (!content.trim()) throw new Error("create_pdf requires non-empty content.");
    const title = typeof input.title === "string" ? input.title : "";
    const bytes = createPdfBytes(title, content);
    await upsertBinaryFile(projectId, path, bytes.toString("base64"));
    return { text: `Created PDF ${path} (${bytes.length} bytes). Open it in the Files tab to preview/download.` };
  }
  if (name === "generate_image") {
    const prompt = typeof input.prompt === "string" ? input.prompt.trim().slice(0, 2000) : "";
    if (!prompt) throw new Error("generate_image requires a prompt.");
    const generated = await generateProviderImage(
      context.connection,
      {
        prompt,
        model: typeof input.model === "string" ? input.model : undefined,
        size: typeof input.size === "string" ? input.size : undefined,
      },
      context.signal,
    );
    await upsertBinaryFile(projectId, path, generated.dataB64);
    return {
      text: `Generated image saved to ${path} (${generated.model}, ${generated.size}). Shown in chat and in the Files tab.`,
      media: {
        name: path.split("/").pop() ?? path,
        mime: generated.mime,
        data: generated.dataB64,
        size: Buffer.from(generated.dataB64, "base64").length,
      },
    };
  }
  if (name === "generate_video") {
    const prompt = typeof input.prompt === "string" ? input.prompt.trim().slice(0, 2000) : "";
    if (!prompt) throw new Error("generate_video requires a prompt.");
    const generated = await generateProviderVideo(
      context.connection,
      {
        prompt,
        model: typeof input.model === "string" ? input.model : undefined,
        seconds: typeof input.seconds === "string" ? input.seconds : undefined,
        aspectRatio: typeof input.aspect_ratio === "string" ? input.aspect_ratio : undefined,
      },
      context.signal,
    );
    const fileName = path.split("/").pop() ?? path;
    try {
      const bytes = await fetchBinaryUrl(generated.url, context.signal, "video");
      await upsertBinaryFile(projectId, path, bytes.toString("base64"));
      return {
        text: `Generated video saved to ${path} (${generated.model}). Shown in chat and in the Files tab.`,
        media: { name: fileName, mime: "video/mp4", data: bytes.toString("base64"), size: bytes.length },
      };
    } catch {
      return {
        text: `Generated video (${generated.model}) — too large to store in the project, watch/download it in chat: ${generated.url}`,
        media: { name: fileName, mime: "video/mp4", data: generated.url, size: 0 },
      };
    }
  }
  throw new Error(`Unknown media mutation: ${name}`);
}
