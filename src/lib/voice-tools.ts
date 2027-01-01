import { and, eq } from "drizzle-orm";
import { db } from "@/db";
import { projectFiles } from "@/db/schema";
import type { AppPreferences } from "./app-preferences";
import type { ProviderTool } from "./provider";
import { fetchOutbound, signalWithTimeout } from "./url-security";

/**
 * Text-to-speech generation (ElevenLabs / Cartesia free tiers). Like image
 * generation, this is a mutating tool: it pauses for approval (it spends
 * provider credits), then stores the returned audio as a `base64:` project
 * file the Files view can play. Keys resolve server-env-first, then the
 * device preference saved in Capabilities settings.
 */

export const VOICE_TOOL_NAME = "text_to_speech";

export const VOICE_MUTATION_TOOLS: ProviderTool[] = [
  {
    name: VOICE_TOOL_NAME,
    description:
      "Generate spoken audio from text with ElevenLabs or Cartesia (free-tier key configured in Capabilities) and save it as an audio file in the project (default audio/<slug>.mp3). Requires approval because it spends provider credits. Optional voiceId/modelId/provider overrides are supported.",
    inputSchema: {
      type: "object",
      properties: {
        text: { type: "string" },
        path: { type: "string", description: "Destination project path, e.g. audio/intro.mp3" },
        voiceId: { type: "string", description: "Provider voice ID (provider defaults apply when omitted)" },
        modelId: { type: "string" },
        provider: { type: "string", enum: ["elevenlabs", "cartesia"] },
      },
      required: ["text"],
      additionalProperties: false,
    },
  },
];

const MAX_TTS_CHARS = 5_000;
const MAX_AUDIO_BYTES = 10_000_000;
const MAX_STORED_BASE64_CHARS = 4_000_000;
const DEFAULT_ELEVENLABS_VOICE = "21m00Tcm4TlvDq8ikWAM";
const DEFAULT_CARTESIA_VOICE = "79a125e8-cd45-4c13-8a67-601dd5349cc1";

type VoiceProviderName = "elevenlabs" | "cartesia";

function cleanVoicePath(value: unknown): string {
  const path = typeof value === "string" ? value.trim().replace(/\\/g, "/").replace(/^\.\//, "") : "";
  if (!path || path.startsWith("/") || path.split("/").includes("..") || path.includes("\u0000")) {
    throw new Error("Paths must stay inside the project root.");
  }
  if (path.length > 240) throw new Error("File path is too long.");
  return path;
}

function slugify(value: string): string {
  return value.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 40) || "speech";
}

/** Destination path for a generated audio file, honoring an explicit input path. */
export function defaultVoicePath(input: Record<string, unknown>): string {
  if (typeof input.path === "string" && input.path.trim()) return cleanVoicePath(input.path);
  const text = typeof input.text === "string" ? input.text : "speech";
  return `audio/${slugify(text.slice(0, 60))}.mp3`;
}

function elevenLabsKey(preferences: AppPreferences): string {
  return process.env.ELEVENLABS_API_KEY?.trim() || preferences.elevenLabsApiKey.trim();
}

function cartesiaKey(preferences: AppPreferences): string {
  return process.env.CARTESIA_API_KEY?.trim() || preferences.cartesiaApiKey.trim();
}

export function voiceToolsConfigured(preferences: AppPreferences): boolean {
  return Boolean(elevenLabsKey(preferences) || cartesiaKey(preferences));
}

function resolveVoiceProvider(input: Record<string, unknown>, preferences: AppPreferences): { provider: VoiceProviderName; apiKey: string } {
  const requested = typeof input.provider === "string" ? input.provider.trim().toLowerCase() : "";
  if (requested === "cartesia" || requested === "elevenlabs") {
    const key = requested === "cartesia" ? cartesiaKey(preferences) : elevenLabsKey(preferences);
    if (!key) throw new Error(`${requested} is not configured. Add its free API key in Capabilities settings (or set the matching env var on the server).`);
    return { provider: requested, apiKey: key };
  }
  const eleven = elevenLabsKey(preferences);
  if (eleven) return { provider: "elevenlabs", apiKey: eleven };
  const cartesia = cartesiaKey(preferences);
  if (cartesia) return { provider: "cartesia", apiKey: cartesia };
  throw new Error("Text-to-speech is not configured. Add an ElevenLabs or Cartesia free-tier API key in Capabilities settings (voice tools).");
}

function validatedSpeechText(input: Record<string, unknown>): string {
  const text = typeof input.text === "string" ? input.text.trim() : "";
  if (!text) throw new Error("text_to_speech requires text.");
  if (text.length > MAX_TTS_CHARS) throw new Error(`Keep text_to_speech under ${MAX_TTS_CHARS} characters per call (split longer narration into parts).`);
  return text;
}

/** Human-readable approval preview for text_to_speech (never includes audio data). */
export function previewVoiceMutation(input: Record<string, unknown>): { path: string; diff: string } {
  const path = defaultVoicePath(input);
  const text = validatedSpeechText(input);
  const requested = typeof input.provider === "string" && input.provider.trim() ? input.provider.trim().toLowerCase() : "configured TTS provider";
  const voice = typeof input.voiceId === "string" && input.voiceId.trim() ? ` voice ${input.voiceId.trim()}` : "";
  return {
    path,
    diff: `Generate speech audio (${requested}${voice}) and save it to ${path}:\n\n${text.slice(0, 2000)}`,
  };
}

async function upsertAudioFile(projectId: string, path: string, dataB64: string): Promise<void> {
  const content = `base64:${dataB64}`;
  if (content.length > MAX_STORED_BASE64_CHARS) throw new Error("Generated audio is too large to store in the project (over ~3 MB encoded). Split the text and generate parts.");
  const [existing] = await db
    .select()
    .from(projectFiles)
    .where(and(eq(projectFiles.projectId, projectId), eq(projectFiles.path, path)))
    .limit(1);
  if (existing) {
    await db.update(projectFiles).set({ content, updatedAt: new Date() }).where(eq(projectFiles.id, existing.id));
  } else {
    await db.insert(projectFiles).values({ projectId, path, content });
  }
}

async function fetchSpeechAudio(provider: VoiceProviderName, apiKey: string, input: Record<string, unknown>, text: string, signal: AbortSignal | undefined): Promise<Buffer> {
  const { signal: combined, cleanup } = signalWithTimeout(signal, 120_000);
  try {
    let response: Response;
    if (provider === "elevenlabs") {
      const voiceId = typeof input.voiceId === "string" && input.voiceId.trim() ? input.voiceId.trim() : DEFAULT_ELEVENLABS_VOICE;
      const modelId = typeof input.modelId === "string" && /^[A-Za-z0-9._-]{1,80}$/.test(input.modelId.trim()) ? input.modelId.trim() : "eleven_multilingual_v2";
      response = await fetchOutbound(`https://api.elevenlabs.io/v1/text-to-speech/${encodeURIComponent(voiceId)}`, {
        method: "POST",
        headers: { "content-type": "application/json", accept: "audio/mpeg", "xi-api-key": apiKey },
        body: JSON.stringify({ text, model_id: modelId, voice_settings: { stability: 0.5, similarity_boost: 0.75 } }),
        signal: combined,
        cache: "no-store",
      }, { label: "ElevenLabs speech endpoint" });
    } else {
      const voiceId = typeof input.voiceId === "string" && input.voiceId.trim() ? input.voiceId.trim() : DEFAULT_CARTESIA_VOICE;
      const modelId = typeof input.modelId === "string" && /^[A-Za-z0-9._-]{1,80}$/.test(input.modelId.trim()) ? input.modelId.trim() : "sonic-2";
      response = await fetchOutbound("https://api.cartesia.ai/tts/bytes", {
        method: "POST",
        headers: { "content-type": "application/json", accept: "audio/mpeg", authorization: `Bearer ${apiKey}`, "cartesia-version": "2024-06-10" },
        body: JSON.stringify({ model_id: modelId, transcript: text, voice: { mode: "id", id: voiceId }, output_format: { container: "mp3", encoding: "mp3", sample_rate: 44100 } }),
        signal: combined,
        cache: "no-store",
      }, { label: "Cartesia speech endpoint" });
    }
    if (!response.ok) {
      const detail = await response.text();
      throw new Error(`Speech generation failed with HTTP ${response.status}: ${detail.slice(0, 400)}`);
    }
    const bytes = Buffer.from(await response.arrayBuffer());
    if (!bytes.length) throw new Error("Speech provider returned no audio.");
    if (bytes.length > MAX_AUDIO_BYTES) throw new Error("Speech provider returned unexpectedly large audio.");
    return bytes;
  } finally {
    cleanup();
  }
}

/** Execute an approved text_to_speech: synthesizes audio and stores it as a project file. */
export async function commitVoiceMutation(
  projectId: string,
  input: Record<string, unknown>,
  context: { preferences: AppPreferences; signal?: AbortSignal },
): Promise<string> {
  const path = defaultVoicePath(input);
  const text = validatedSpeechText(input);
  const { provider, apiKey } = resolveVoiceProvider(input, context.preferences);
  const bytes = await fetchSpeechAudio(provider, apiKey, input, text, context.signal);
  await upsertAudioFile(projectId, path, bytes.toString("base64"));
  return `Generated speech audio saved to ${path} (${provider}, ${bytes.length} bytes). Open it in the Files tab to play/download.`;
}
