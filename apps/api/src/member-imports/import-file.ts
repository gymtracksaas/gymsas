import type { Request } from 'express';
import { CustomerDomainError } from '../customer-domain/errors/customer-domain.error.js';
import { MAX_IMPORT_FILE_BYTES } from './reader/import-limits.js';

export type UploadedImportFile = {
  bytes: Buffer;
  filename?: string;
};

function sanitizeFilename(raw: unknown): string | undefined {
  if (typeof raw !== 'string') return undefined;
  let decoded = raw;
  try {
    decoded = decodeURIComponent(raw);
  } catch {
    decoded = raw;
  }
  const trimmed = decoded.replaceAll('\0', '').replace(/[\r\n]/g, '').trim().slice(0, 180);
  if (!trimmed) return undefined;
  const base = trimmed.split(/[\\/]/).pop() ?? '';
  return base || undefined;
}

export async function readImportUpload(
  request: Pick<Request, 'headers'> & AsyncIterable<unknown>,
): Promise<UploadedImportFile> {
  const contentType = typeof request.headers['content-type'] === 'string'
    ? request.headers['content-type'].split(';', 1)[0]?.trim().toLowerCase()
    : undefined;
  if (contentType === 'application/json' || contentType === 'application/x-www-form-urlencoded') {
    throw new CustomerDomainError('IMPORT_FILE_UNSUPPORTED_TYPE');
  }
  const declaredLength = request.headers['content-length'];
  if (typeof declaredLength === 'string' && /^[0-9]+$/.test(declaredLength)) {
    if (Number(declaredLength) > MAX_IMPORT_FILE_BYTES) {
      throw new CustomerDomainError('IMPORT_FILE_TOO_LARGE');
    }
  }
  const chunks: Uint8Array[] = [];
  let size = 0;
  for await (const chunk of request) {
    if (!(chunk instanceof Uint8Array)) {
      throw new CustomerDomainError('IMPORT_FILE_DAMAGED');
    }
    size += chunk.length;
    if (size > MAX_IMPORT_FILE_BYTES) {
      throw new CustomerDomainError('IMPORT_FILE_TOO_LARGE');
    }
    chunks.push(chunk);
  }
  if (size === 0) {
    throw new CustomerDomainError('IMPORT_FILE_EMPTY');
  }
  return {
    bytes: Buffer.concat(chunks, size),
    filename: sanitizeFilename(request.headers['x-import-filename']),
  };
}
