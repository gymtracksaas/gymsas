import { setTimeout as delay } from 'node:timers/promises';
import { logoAsPng } from '../profile-photos/photo-processing.js';
import type { ProfilePhotoStorageService } from '../profile-photos/profile-photo-storage.service.js';

const LOGO_WAIT_MS = 2_000;

export async function readReportLogo(
  photos: Pick<ProfilePhotoStorageService, 'read'>,
  logo: { prefix: string; version: string },
): Promise<Buffer | null> {
  const stop = new AbortController();
  try {
    const stored = await Promise.race([photos.read(logo), delay(LOGO_WAIT_MS, null, { signal: stop.signal })]);
    return stored && await logoAsPng(stored);
  } catch {
    return null;
  } finally {
    stop.abort();
  }
}
