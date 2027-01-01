import type * as Sharp from 'sharp';
import { CustomerDomainError } from '../customer-domain/errors/customer-domain.error.js';
import { MAX_STORED_PHOTO_BYTES, PHOTO_FORMATS, type ProfilePhoto } from './photo-file.js';

export const PROFILE_PHOTO_SIZE = 256;
const TARGET_PHOTO_BYTES = 30_000;
const MAX_INPUT_PIXELS = 16_777_216;
const QUALITY_STEPS = [86, 78, 68, 56, 44, 32, 20] as const;

let loaded: Promise<typeof Sharp.default> | undefined;

async function loadSharp(): Promise<typeof Sharp.default> {
  loaded ??= import('sharp').then(({ default: sharp }) => {
    sharp.cache(false);
    sharp.concurrency(1);
    sharp.block({ operation: ['VipsForeignLoad'] });
    sharp.unblock({ operation: ['VipsForeignLoadJpegBuffer', 'VipsForeignLoadPngBuffer', 'VipsForeignLoadWebpBuffer'] });
    return sharp;
  }).catch((error: unknown) => {
    loaded = undefined;
    throw error;
  });
  return loaded;
}

export async function encodeProfilePhoto(photo: ProfilePhoto): Promise<Buffer> {
  let sharp: typeof Sharp.default;
  try {
    sharp = await loadSharp();
  } catch {
    throw new CustomerDomainError('SERVICE_UNAVAILABLE');
  }
  try {
    const source = sharp(photo.bytes, { limitInputPixels: MAX_INPUT_PIXELS, failOn: 'warning', animated: false });
    if ((await source.metadata()).format !== PHOTO_FORMATS[photo.type]) throw new Error('Photo type mismatch');
    const { data, info } = await source
      .autoOrient()
      .resize(PROFILE_PHOTO_SIZE, PROFILE_PHOTO_SIZE, { fit: 'cover' })
      .flatten({ background: '#ffffff' })
      .toColourspace('srgb')
      .timeout({ seconds: 5 })
      .raw()
      .toBuffer({ resolveWithObject: true });
    let encoded: Buffer | undefined;
    for (const quality of QUALITY_STEPS) {
      encoded = await sharp(data, { raw: { width: info.width, height: info.height, channels: info.channels } })
        .webp({ quality, effort: 5, smartSubsample: true })
        .toBuffer();
      if (encoded.length <= TARGET_PHOTO_BYTES) return encoded;
    }
    if (!encoded || encoded.length > MAX_STORED_PHOTO_BYTES) throw new Error('Photo cannot fit the stored limit');
    return encoded;
  } catch {
    throw new CustomerDomainError('INVALID_PHOTO');
  }
}

export async function logoAsPng(stored: Buffer): Promise<Buffer> {
  const sharp = await loadSharp();
  return sharp(stored, { limitInputPixels: MAX_INPUT_PIXELS, failOn: 'warning', animated: false })
    .timeout({ seconds: 2 })
    .png()
    .toBuffer();
}
