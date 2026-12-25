import sharp from 'sharp';
import { CustomerDomainError } from '../customer-domain/errors/customer-domain.error.js';
import { MAX_STORED_PHOTO_BYTES } from './photo-file.js';
import { encodeProfilePhoto, PROFILE_PHOTO_SIZE } from './photo-processing.js';

function noise(width: number, height: number): Buffer {
  const pixels = Buffer.alloc(width * height * 3);
  let state = 1;
  for (let index = 0; index < pixels.length; index += 1) {
    state = (state * 1_103_515_245 + 12_345) % 2_147_483_648;
    pixels[index] = state >>> 16;
  }
  return pixels;
}

const halves = (type: 'png' | 'jpeg' | 'webp') => sharp({ create: { width: 400, height: 400, channels: 3, background: '#0000ff' } })
  .composite([{ input: { create: { width: 400, height: 200, channels: 3, background: '#ff0000' } }, top: 0, left: 0 }])
  .toFormat(type);

async function pixel(bytes: Buffer, x: number, y: number): Promise<number[]> {
  const { data, info } = await sharp(bytes).raw().toBuffer({ resolveWithObject: true });
  const offset = (y * info.width + x) * info.channels;
  return [...data.subarray(offset, offset + 3)];
}

describe('profile photo encoding', () => {
  it.each(['jpeg', 'png', 'webp'] as const)('stores a 256 px WebP from %s input', async (type) => {
    const encoded = await encodeProfilePhoto({ bytes: await halves(type).toBuffer(), type: `image/${type}` });
    expect(await sharp(encoded).metadata()).toMatchObject({ format: 'webp', width: PROFILE_PHOTO_SIZE, height: PROFILE_PHOTO_SIZE });
    expect(encoded.length).toBeLessThanOrEqual(30_000);
  });

  it('applies the EXIF orientation and strips metadata', async () => {
    const bytes = await halves('jpeg').withExif({ IFD0: { Copyright: 'private-marker' } }).withMetadata({ orientation: 6 }).toBuffer();
    expect((await sharp(bytes).metadata()).orientation).toBe(6);
    const encoded = await encodeProfilePhoto({ bytes, type: 'image/jpeg' });
    const metadata = await sharp(encoded).metadata();
    expect(metadata.exif).toBeUndefined();
    expect(metadata.icc).toBeUndefined();
    expect(metadata.orientation).toBeUndefined();
    const [leftRed = 0, , leftBlue = 0] = await pixel(encoded, 20, 128);
    const [rightRed = 0, , rightBlue = 0] = await pixel(encoded, 236, 128);
    expect(leftBlue).toBeGreaterThan(leftRed);
    expect(rightRed).toBeGreaterThan(rightBlue);
  });

  it('keeps a worst-case detailed image within the stored limit', async () => {
    const bytes = await sharp(noise(512, 512), { raw: { width: 512, height: 512, channels: 3 } }).jpeg({ quality: 90 }).toBuffer();
    expect((await encodeProfilePhoto({ bytes, type: 'image/jpeg' })).length).toBeLessThanOrEqual(MAX_STORED_PHOTO_BYTES);
  });

  it('rejects bytes that are not an image, a truncated image, a mismatched type and excessive dimensions', async () => {
    const jpeg = await halves('jpeg').toBuffer();
    const huge = await sharp({ create: { width: 5000, height: 5000, channels: 3, background: '#ffffff' } }).png().toBuffer();
    const inputs = [
      { bytes: Buffer.from('not an image'), type: 'image/png' as const },
      { bytes: Buffer.alloc(0), type: 'image/png' as const },
      { bytes: jpeg.subarray(0, Math.floor(jpeg.length / 2)), type: 'image/jpeg' as const },
      { bytes: jpeg, type: 'image/png' as const },
      { bytes: huge, type: 'image/png' as const },
    ];
    for (const input of inputs) await expect(encodeProfilePhoto(input)).rejects.toEqual(new CustomerDomainError('INVALID_PHOTO'));
  });
});
