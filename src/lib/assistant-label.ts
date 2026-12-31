import type { ProviderDTO } from "./types";

type LabelSource = Pick<ProviderDTO, "name" | "protocol"> | null | undefined;

/**
 * Name shown next to assistant messages in chats and exports.
 *
 * The harness can talk to Anthropic or any OpenAI-compatible endpoint, so the
 * reply must not be labelled "Claude" when a different provider produced it.
 */
export function assistantLabel(provider: LabelSource): string {
  if (!provider) return "Assistant";
  if (provider.protocol === "anthropic") return "Claude";
  const name = provider.name?.trim();
  return name || "Assistant";
}
