import type { Request } from 'express';
import { CustomerDomainError } from '../customer-domain/errors/customer-domain.error.js';

export const MAX_PROFILE_PHOTO_BYTES = 1_048_576;
export const MAX_STORED_PHOTO_BYTES = 50_000;
export const PHOTO_FORMATS = { 'image/jpeg': 'jpeg', 'image/png': 'png', 'image/webp': 'webp' } as const;
export type ProfilePhoto = { bytes: Buffer; type: keyof typeof PHOTO_FORMATS };

function isPhotoType(value: string | undefined): value is ProfilePhoto['type'] {
  return value !== undefined && Object.hasOwn(PHOTO_FORMATS, value);
}

export async function readProfilePhoto(request: Pick<Request, 'headers'> & AsyncIterable<unknown>): Promise<ProfilePhoto> {
  const type = request.headers['content-type'];
  if (!isPhotoType(type)) throw new CustomerDomainError('INVALID_PHOTO');
  const chunks: Uint8Array[] = [];
  let size = 0;
  for await (const chunk of request) {
    if (!(chunk instanceof Uint8Array)) throw new CustomerDomainError('INVALID_PHOTO');
    size += chunk.length;
    if (size <= MAX_PROFILE_PHOTO_BYTES) chunks.push(chunk);
  }
  if (size > MAX_PROFILE_PHOTO_BYTES) throw new CustomerDomainError('PHOTO_TOO_LARGE');
  return { bytes: Buffer.concat(chunks, size), type };
}
