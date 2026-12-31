import { describe, expect, it } from "vitest";
import { OMITTED_IMAGE_NOTE, trimHistoricalImages } from "@/lib/chat-context";

const anthropicImage = { type: "image", source: { type: "base64", media_type: "image/jpeg", data: "AAAA" } };
const openaiImage = { type: "image_url", image_url: { url: "data:image/jpeg;base64,AAAA" } };

describe("trimHistoricalImages", () => {
  it("keeps images in the most recent user turn only", () => {
    const messages = [
      { role: "user", content: [{ type: "text", text: "first" }, anthropicImage] },
      { role: "assistant", content: [{ type: "text", text: "seen" }] },
      { role: "user", content: [{ type: "text", text: "second" }, anthropicImage] },
    ];

    const trimmed = trimHistoricalImages(messages);

    expect(JSON.stringify(trimmed[0])).toContain(OMITTED_IMAGE_NOTE);
    expect(JSON.stringify(trimmed[0])).not.toContain('"image"');
    expect(trimmed[0]).toMatchObject({ role: "user" });
    expect(JSON.stringify(trimmed[0])).toContain("first");
    expect(trimmed[2]).toBe(messages[2]);
    // Input is not mutated.
    expect(JSON.stringify(messages[0])).toContain('"image"');
  });

  it("strips OpenAI image blocks from older turns", () => {
    const messages = [
      { role: "user", content: [{ type: "text", text: "older" }, openaiImage] },
      { role: "assistant", content: "ok" },
      { role: "user", content: "text only" },
      { role: "user", content: [{ type: "text", text: "newest" }, openaiImage] },
    ];

    const trimmed = trimHistoricalImages(messages);

    expect(JSON.stringify(trimmed[0])).not.toContain("image_url");
    expect(JSON.stringify(trimmed[0])).toContain(OMITTED_IMAGE_NOTE);
    expect(trimmed[3]).toBe(messages[3]);
  });

  it("keeps plain string conversations untouched", () => {
    const messages = [
      { role: "user", content: "hello" },
      { role: "assistant", content: "hi" },
    ];
    expect(trimHistoricalImages(messages)).toBe(messages);
  });

  it("supports keeping several recent image turns", () => {
    const messages = [
      { role: "user", content: [anthropicImage] },
      { role: "user", content: [anthropicImage] },
    ];
    const trimmed = trimHistoricalImages(messages, 2);
    expect(trimmed).toBe(messages);
  });
});
