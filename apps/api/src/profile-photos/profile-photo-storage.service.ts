import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { CustomerDomainError } from '../customer-domain/errors/customer-domain.error.js';
import { MAX_STORED_PHOTO_BYTES } from './photo-file.js';

const BUCKET = 'gymtrack-profile-photos';
const ORPHAN_AGE_MS = 10 * 60_000;
const LIST_LIMIT = 100;

type PhotoVersion = { prefix: string; version: string };

function objectPath({ prefix, version }: PhotoVersion): string {
  return `${prefix}/${version}.webp`;
}

async function isMissingObject(response: globalThis.Response): Promise<boolean> {
  if (response.status !== 400 && response.status !== 404) return false;
  const body: unknown = await response.json().catch(() => null);
  if (!body || typeof body !== 'object') return false;
  return ('code' in body && body.code === 'NoSuchKey') || ('error' in body && body.error === 'not_found');
}

async function discard(response: globalThis.Response): Promise<void> {
  await response.body?.cancel().catch(() => undefined);
}

@Injectable()
export class ProfilePhotoStorageService {
  constructor(private readonly config: ConfigService) {}

  private async send(path: string, init: { method: string; headers?: Record<string, string>; body?: string | Uint8Array<ArrayBuffer> }): Promise<globalThis.Response> {
    const base = this.config.get<string>('SUPABASE_URL');
    const secret = this.config.get<string>('SUPABASE_SECRET_KEY');
    if (!base || !secret) throw new CustomerDomainError('SERVICE_UNAVAILABLE');
    try {
      return await fetch(new URL(`/storage/v1/object/${path}`, base), {
        ...init,
        headers: { ...init.headers, apikey: secret, ...(secret.startsWith('sb_secret_') ? {} : { authorization: `Bearer ${secret}` }) },
        signal: AbortSignal.timeout(10_000),
        cache: 'no-store',
        redirect: 'error',
      });
    } catch {
      throw new CustomerDomainError('SERVICE_UNAVAILABLE');
    }
  }

  async read(photo: PhotoVersion): Promise<Buffer | null> {
    const response = await this.send(`${BUCKET}/${objectPath(photo)}`, { method: 'GET' });
    if (!response.ok) {
      if (await isMissingObject(response)) return null;
      await discard(response);
      throw new CustomerDomainError('SERVICE_UNAVAILABLE');
    }
    if (response.headers.get('content-type')?.split(';', 1)[0] !== 'image/webp' ||
      Number(response.headers.get('content-length')) > MAX_STORED_PHOTO_BYTES) {
      await discard(response);
      throw new CustomerDomainError('SERVICE_UNAVAILABLE');
    }
    const bytes = await response.arrayBuffer().catch(() => null);
    if (!bytes || bytes.byteLength > MAX_STORED_PHOTO_BYTES) throw new CustomerDomainError('SERVICE_UNAVAILABLE');
    return Buffer.from(bytes);
  }

  async write(photo: PhotoVersion, bytes: Buffer): Promise<void> {
    const response = await this.send(`${BUCKET}/${objectPath(photo)}`, {
      method: 'POST',
      headers: { 'content-type': 'image/webp', 'x-upsert': 'false', 'cache-control': 'max-age=0' },
      body: new Uint8Array(bytes),
    });
    await discard(response);
    if (!response.ok) throw new CustomerDomainError('SERVICE_UNAVAILABLE');
  }

  async remove(photo: PhotoVersion): Promise<void> {
    await this.removePaths([objectPath(photo)]);
  }

  async removeStale(prefix: string, current: string, replaced: string | null): Promise<void> {
    const response = await this.send(`list/${BUCKET}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ prefix, limit: LIST_LIMIT, offset: 0 }),
    });
    if (!response.ok) {
      await discard(response);
      throw new CustomerDomainError('SERVICE_UNAVAILABLE');
    }
    const entries: unknown = await response.json().catch(() => null);
    if (!Array.isArray(entries)) throw new CustomerDomainError('SERVICE_UNAVAILABLE');
    const oldest = Date.now() - ORPHAN_AGE_MS;
    const stale = entries.flatMap((entry: unknown) => {
      if (!entry || typeof entry !== 'object' || !('name' in entry) || typeof entry.name !== 'string') return [];
      if (entry.name === `${current}.webp`) return [];
      const created = 'created_at' in entry && typeof entry.created_at === 'string' ? Date.parse(entry.created_at) : Number.NaN;
      return entry.name === `${replaced}.webp` || created < oldest ? [`${prefix}/${entry.name}`] : [];
    });
    if (stale.length > 0) await this.removePaths(stale);
  }

  private async removePaths(prefixes: string[]): Promise<void> {
    const response = await this.send(BUCKET, {
      method: 'DELETE',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ prefixes }),
    });
    await discard(response);
    if (!response.ok) throw new CustomerDomainError('SERVICE_UNAVAILABLE');
  }
}
