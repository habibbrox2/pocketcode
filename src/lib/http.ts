import { NextResponse, type NextRequest } from "next/server";

export class HttpError extends Error {
  readonly status: number;

  constructor(message: string, status = 400) {
    super(message);
    this.name = "HttpError";
    this.status = status;
  }
}

export function apiError(error: unknown, status = 400) {
  const message = error instanceof Error ? error.message : "Unexpected server error";
  const resolvedStatus = error instanceof HttpError ? error.status : status;
  return NextResponse.json({ error: message }, { status: resolvedStatus });
}

export function requiredString(value: unknown, label: string, maximum = 500) {
  if (typeof value !== "string" || !value.trim()) throw new Error(`${label} is required.`);
  if (value.length > maximum) throw new Error(`${label} must be under ${maximum} characters.`);
  return value.trim();
}

/**
 * Parse a JSON request body with a hard size ceiling. The Content-Length
 * header is only a hint (and can lie), so the decoded text is measured too.
 * Agent requests carry base64 attachments and opt into a larger ceiling at
 * their call site; everything else stays small.
 */
export async function readJsonBody<T = unknown>(request: NextRequest, maximumBytes = 1_000_000): Promise<T> {
  const declared = Number(request.headers.get("content-length") ?? "");
  if (Number.isFinite(declared) && declared > maximumBytes) {
    throw new HttpError(`Request body exceeds the ${maximumBytes.toLocaleString()} byte limit.`, 413);
  }
  const text = await request.text();
  const actual = new TextEncoder().encode(text).byteLength;
  if (actual > maximumBytes) {
    throw new HttpError(`Request body exceeds the ${maximumBytes.toLocaleString()} byte limit.`, 413);
  }
  if (!text.trim()) throw new HttpError("A JSON request body is required.", 400);
  try {
    return JSON.parse(text) as T;
  } catch {
    throw new HttpError("Request body must be valid JSON.", 400);
  }
}
