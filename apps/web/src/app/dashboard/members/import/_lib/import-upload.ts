export const MAX_IMPORT_UPLOAD_BYTES = 5_242_880;

export async function readBoundedUpload(request: Request): Promise<Uint8Array | "too_large" | "empty"> {
  const declared = request.headers.get("content-length");
  if (declared && /^[0-9]+$/.test(declared) && Number(declared) > MAX_IMPORT_UPLOAD_BYTES) {
    return "too_large";
  }
  const reader = request.body?.getReader();
  if (!reader) return "empty";
  const chunks: Uint8Array[] = [];
  let size = 0;
  while (true) {
    const part = await reader.read();
    if (part.done) break;
    size += part.value.byteLength;
    if (size > MAX_IMPORT_UPLOAD_BYTES) {
      await reader.cancel().catch(() => undefined);
      return "too_large";
    }
    chunks.push(part.value);
  }
  if (size === 0) return "empty";
  const bytes = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return bytes;
}

export function sanitizeUploadFilename(raw: string | null): string | undefined {
  if (!raw) return undefined;
  const cleaned = raw.replaceAll("\0", "").replace(/[\r\n]/g, "").trim().slice(0, 180);
  return cleaned || undefined;
}
