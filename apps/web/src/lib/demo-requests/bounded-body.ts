/**
 * Read a JSON body with a real byte bound.
 *
 * Next.js buffers a Route Handler body before the handler can inspect it, so a
 * declared `Content-Length` check alone is bypassable with a chunked or
 * compressed request. This reader consumes the request stream itself, stops as
 * soon as the actual byte count exceeds the bound, and only then parses.
 */

export const BOUNDED_BODY_MAX_BYTES = 8_192;

export type BoundedBodyResult =
  | { ok: true; value: unknown }
  | { ok: false; reason: "too_large" | "unsupported_encoding" | "invalid" };

function concat(chunks: Uint8Array[]): Uint8Array {
  const total = chunks.reduce((sum, chunk) => sum + chunk.byteLength, 0);
  const merged = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    merged.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return merged;
}

export async function readBoundedJsonBody(
  request: Request,
  maxBytes: number = BOUNDED_BODY_MAX_BYTES,
): Promise<BoundedBodyResult> {
  const encoding = request.headers.get("content-encoding");
  if (encoding && encoding.trim().length > 0 && encoding.toLowerCase() !== "identity") {
    return { ok: false, reason: "unsupported_encoding" };
  }

  const declared = Number(request.headers.get("content-length") ?? "0");
  if (Number.isFinite(declared) && declared > maxBytes) {
    return { ok: false, reason: "too_large" };
  }

  if (!request.body) return { ok: false, reason: "invalid" };

  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!value) continue;
      total += value.byteLength;
      if (total > maxBytes) {
        await reader.cancel().catch(() => undefined);
        return { ok: false, reason: "too_large" };
      }
      chunks.push(value);
    }
  } catch {
    await reader.cancel().catch(() => undefined);
    return { ok: false, reason: "invalid" };
  }

  try {
    const text = new TextDecoder("utf-8", { fatal: true }).decode(concat(chunks));
    return { ok: true, value: JSON.parse(text) as unknown };
  } catch {
    return { ok: false, reason: "invalid" };
  }
}
