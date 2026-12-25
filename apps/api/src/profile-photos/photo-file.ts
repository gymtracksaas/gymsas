import type { Request } from 'express';
import { CustomerDomainError } from '../customer-domain/errors/customer-domain.error.js';

export const MAX_PROFILE_PHOTO_BYTES = 1_048_576;
export const MAX_STORED_PHOTO_BYTES = 50_000;
const PROFILE_PHOTO_TYPES = ['image/jpeg', 'image/png', 'image/webp'] as const;
export type ProfilePhotoType = (typeof PROFILE_PHOTO_TYPES)[number];

export function isProfilePhotoType(value: unknown): value is ProfilePhotoType {
  return value === 'image/jpeg' || value === 'image/png' || value === 'image/webp';
}

export async function readProfilePhoto(request: Pick<Request, 'headers'> & AsyncIterable<unknown>): Promise<{ bytes: Buffer; type: ProfilePhotoType }> {
  const type = request.headers['content-type'];
  if (!isProfilePhotoType(type)) {
    throw new CustomerDomainError('INVALID_PHOTO');
  }
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const value of request) {
    const chunkValue: unknown = value;
    if (!(chunkValue instanceof Uint8Array)) throw new CustomerDomainError('INVALID_PHOTO');
    const chunk = Buffer.from(chunkValue);
    size += chunk.length;
    if (size > MAX_PROFILE_PHOTO_BYTES) throw new CustomerDomainError('PHOTO_TOO_LARGE');
    chunks.push(chunk);
  }
  const bytes = Buffer.concat(chunks, size);
  if (!matchesPhotoType(bytes, type)) throw new CustomerDomainError('INVALID_PHOTO');
  return { bytes, type };
}

function matchesPhotoType(bytes: Buffer, type: ProfilePhotoType): boolean {
  if (type === 'image/png') return bytes.length >= 24 && bytes.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))
    && bytes.readUInt32BE(8) === 13 && bytes.toString('ascii', 12, 16) === 'IHDR';
  if (type === 'image/jpeg') return bytes.length >= 4 && bytes[0] === 255 && bytes[1] === 216 && bytes[2] === 255 && bytes.at(-2) === 255 && bytes.at(-1) === 217;
  return bytes.length >= 16 && bytes.toString('ascii', 0, 4) === 'RIFF' && bytes.toString('ascii', 8, 12) === 'WEBP'
    && bytes.readUInt32LE(4) === bytes.length - 8;
}
