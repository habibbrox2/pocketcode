type ConversationMessage = Record<string, unknown>;

export const OMITTED_IMAGE_NOTE = "[image from an earlier turn omitted to keep the request small]";

function isImageBlock(block: unknown): boolean {
  if (!block || typeof block !== "object") return false;
  const type = (block as Record<string, unknown>).type;
  return type === "image" || type === "image_url";
}

/**
 * Keep every older turn's text but drop its base64 images.
 *
 * Saved run state keeps user images so a retry can resend them, but replaying
 * that history on every later run makes requests grow without limit until a
 * provider rejects them. Only the most recent image-bearing turns are kept.
 */
export function trimHistoricalImages(messages: ConversationMessage[], keepRecentTurns = 1): ConversationMessage[] {
  const keep = new Set<number>();
  for (let index = messages.length - 1; index >= 0 && keep.size < keepRecentTurns; index -= 1) {
    const content = messages[index]?.content;
    if (messages[index]?.role === "user" && Array.isArray(content) && content.some(isImageBlock)) {
      keep.add(index);
    }
  }
  if (!keep.size) return messages;
  let changed = false;
  const next = messages.map((message, index) => {
    if (keep.has(index) || !Array.isArray(message.content)) return message;
    let replaced = false;
    const content = (message.content as unknown[]).map((block) => {
      if (!isImageBlock(block)) return block;
      replaced = true;
      return { type: "text", text: OMITTED_IMAGE_NOTE };
    });
    if (!replaced) return message;
    changed = true;
    return { ...message, content };
  });
  return changed ? next : messages;
}
