import { Readable } from 'node:stream';
import { CustomerDomainError } from '../customer-domain/errors/customer-domain.error.js';
import { MAX_PROFILE_PHOTO_BYTES, isProfilePhotoType, readProfilePhoto } from './photo-file.js';

const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Y9TWq0AAAAASUVORK5CYII=', 'base64');

function incoming(bytes: Buffer, type: string) {
  return Object.assign(Readable.from([bytes]), { headers: { 'content-type': type } });
}

describe('profile photo input', () => {
  it('accepts a bounded image with matching content type', async () => {
    expect(isProfilePhotoType('image/png')).toBe(true);
    await expect(readProfilePhoto(incoming(png, 'image/png'))).resolves.toEqual({ bytes: png, type: 'image/png' });
  });

  it('rejects a spoofed image, unsupported content type and oversized body', async () => {
    await expect(readProfilePhoto(incoming(Buffer.from('not an image'), 'image/png'))).rejects.toBeInstanceOf(CustomerDomainError);
    await expect(readProfilePhoto(incoming(png, 'image/svg+xml'))).rejects.toBeInstanceOf(CustomerDomainError);
    await expect(readProfilePhoto(incoming(Buffer.alloc(MAX_PROFILE_PHOTO_BYTES + 1), 'image/png'))).rejects.toBeInstanceOf(CustomerDomainError);
  });
});
