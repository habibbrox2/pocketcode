/**
 * Minimal PDF writing and text extraction shared by the PDF tools.
 *
 * Writing hand-rolls a small valid PDF (Helvetica, wrapped plain text,
 * multi-page) so generated documents have no third-party dependency.
 * Reading uses pdfjs-dist's legacy Node build for real-world PDFs
 * (compressed streams, embedded fonts, ToUnicode maps).
 */

const PAGE_WIDTH = 612;
const PAGE_HEIGHT = 792;
const MARGIN = 64;
const FONT_SIZE = 11;
const LINE_HEIGHT = 15;
const CHARS_PER_LINE = 85;
const LINES_PER_PAGE = Math.floor((PAGE_HEIGHT - MARGIN * 2) / LINE_HEIGHT) - 1;

function escapePdfText(value: string): string {
  return value
    .replace(/[^\x20-\x7E]/g, "?")
    .replace(/\\/g, "\\\\")
    .replace(/\(/g, "\\(")
    .replace(/\)/g, "\\)");
}

function wrapLine(line: string): string[] {
  const trimmed = line.trim();
  if (!trimmed) return [""];
  const words = trimmed.split(/\s+/);
  const lines: string[] = [];
  let current = "";
  for (const word of words) {
    if (word.length > CHARS_PER_LINE) {
      if (current) { lines.push(current); current = ""; }
      for (let index = 0; index < word.length; index += CHARS_PER_LINE) {
        lines.push(word.slice(index, index + CHARS_PER_LINE));
      }
      continue;
    }
    if (!current) current = word;
    else if (current.length + 1 + word.length <= CHARS_PER_LINE) current += ` ${word}`;
    else { lines.push(current); current = word; }
  }
  if (current) lines.push(current);
  return lines.length ? lines : [""];
}

/** Create a simple multi-page text PDF. ASCII text only (non-ASCII becomes ?). */
export function createPdfBytes(title: string, content: string): Buffer {
  const allLines: string[] = [];
  if (title.trim()) allLines.push(title.trim(), "");
  for (const rawLine of content.replace(/\r\n?/g, "\n").split("\n")) {
    allLines.push(...wrapLine(rawLine));
  }
  const pages: string[][] = [];
  for (let index = 0; index < allLines.length; index += LINES_PER_PAGE) {
    pages.push(allLines.slice(index, index + LINES_PER_PAGE));
  }
  if (!pages.length) pages.push([""]);

  // Object layout: 1 Catalog, 2 Pages, 3 Font, then per page: Page + Contents.
  const objects: string[] = [];
  const pageRefs: number[] = [];
  const contentRefs: number[] = [];
  let nextRef = 4;
  for (let index = 0; index < pages.length; index += 1) {
    pageRefs.push(nextRef);
    contentRefs.push(nextRef + 1);
    nextRef += 2;
  }
  objects[1] = `<< /Type /Catalog /Pages 2 0 R >>`;
  objects[2] = `<< /Type /Pages /Kids [${pageRefs.map((ref) => `${ref} 0 R`).join(" ")}] /Count ${pages.length} >>`;
  objects[3] = `<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>`;
  pages.forEach((lines, index) => {
    const pageRef = pageRefs[index];
    const contentRef = contentRefs[index];
    objects[pageRef] = `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${PAGE_WIDTH} ${PAGE_HEIGHT}] /Contents ${contentRef} 0 R /Resources << /Font << /F1 3 0 R >> >> >>`;
    const commands = [
      `BT /F1 ${FONT_SIZE} Tf ${LINE_HEIGHT} TL ${MARGIN} ${PAGE_HEIGHT - MARGIN} Td`,
      ...lines.map((line) => `(${escapePdfText(line)}) Tj T*`),
      "ET",
    ].join("\n");
    objects[contentRef] = `<< /Length ${Buffer.byteLength(commands, "latin1")} >>\nstream\n${commands}\nendstream`;
  });

  let output = "%PDF-1.4\n";
  const offsets: number[] = [0];
  for (let ref = 1; ref < nextRef; ref += 1) {
    offsets[ref] = Buffer.byteLength(output, "latin1");
    output += `${ref} 0 obj\n${objects[ref]}\nendobj\n`;
  }
  const xrefStart = Buffer.byteLength(output, "latin1");
  output += `xref\n0 ${nextRef}\n0000000000 65535 f \n`;
  for (let ref = 1; ref < nextRef; ref += 1) {
    output += `${String(offsets[ref]).padStart(10, "0")} 00000 n \n`;
  }
  output += `trailer\n<< /Size ${nextRef} /Root 1 0 R >>\nstartxref\n${xrefStart}\n%%EOF\n`;
  return Buffer.from(output, "latin1");
}

type PdfTextItem = { str?: string; hasEOL?: boolean };
type PdfDocumentLike = {
  numPages: number;
  getPage: (pageNumber: number) => Promise<{
    getTextContent: () => Promise<{ items: PdfTextItem[] }>;
  }>;
  destroy: () => Promise<void>;
};
type PdfJsLike = {
  getDocument: (parameters: { data: Uint8Array }) => { promise: Promise<PdfDocumentLike> };
};

/** Extract text (with page markers) from PDF bytes using pdfjs-dist. */
export async function extractPdfText(data: Uint8Array, maxPages = 10, maxChars = 60_000): Promise<{ pages: number; text: string; truncated: boolean }> {
  const pdfjs = await import("pdfjs-dist/legacy/build/pdf.mjs") as unknown as PdfJsLike;
  // pdf.js rejects Buffer instances; always hand it a plain Uint8Array copy.
  const bytes = new Uint8Array(data);
  const doc = await pdfjs.getDocument({ data: bytes }).promise;
  try {
    const pageCount = doc.numPages;
    const limit = Math.min(pageCount, Math.max(1, Math.floor(maxPages) || 10));
    const sections: string[] = [];
    let total = 0;
    let truncated = false;
    for (let pageNumber = 1; pageNumber <= limit; pageNumber += 1) {
      const page = await doc.getPage(pageNumber);
      const content = await page.getTextContent();
      let text = "";
      for (const item of content.items) {
        if (typeof item.str !== "string") continue;
        text += item.str + (item.hasEOL ? "\n" : " ");
      }
      const section = `--- Page ${pageNumber} ---\n${text.trim() || "(no extractable text on this page)"}`;
      total += section.length;
      if (total > maxChars) {
        sections.push(section.slice(0, Math.max(0, maxChars - (total - section.length))));
        truncated = true;
        break;
      }
      sections.push(section);
    }
    if (limit < pageCount) truncated = true;
    return { pages: pageCount, text: sections.join("\n\n"), truncated };
  } finally {
    await doc.destroy().catch(() => undefined);
  }
}
