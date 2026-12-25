import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { CustomerDomainError } from '../customer-domain/errors/customer-domain.error.js';
import { isProfilePhotoType, MAX_PROFILE_PHOTO_BYTES, type ProfilePhotoType } from './photo-file.js';

const BUCKET = 'gymtrack-profile-photos';

@Injectable()
export class ProfilePhotoStorageService {
  constructor(private readonly config: ConfigService) {}

  private endpoint(path: string): URL {
    const base = this.config.get<string>('SUPABASE_URL');
    const secret = this.config.get<string>('SUPABASE_SECRET_KEY');
    if (!base || !secret) throw new CustomerDomainError('SERVICE_UNAVAILABLE');
    return new URL(`/storage/v1/object/${BUCKET}/${path}`, base);
  }

  private headers(): Record<string, string> {
    const secret = this.config.get<string>('SUPABASE_SECRET_KEY');
    if (!secret) throw new CustomerDomainError('SERVICE_UNAVAILABLE');
    return {
      apikey: secret,
      ...(secret.startsWith('sb_secret_') ? {} : { authorization: `Bearer ${secret}` }),
    };
  }

  private async send(path: string, init: RequestInit): Promise<globalThis.Response> {
    const headers = new Headers(init.headers);
    for (const [name, value] of Object.entries(this.headers())) headers.set(name, value);
    try {
      return await fetch(this.endpoint(path), {
        ...init,
        headers,
        signal: AbortSignal.timeout(10_000),
        cache: 'no-store',
        redirect: 'error',
      });
    } catch {
      throw new CustomerDomainError('SERVICE_UNAVAILABLE');
    }
  }

  async read(path: string): Promise<{ bytes: Buffer; type: ProfilePhotoType }> {
    const response = await this.send(path, { method: 'GET' });
    if (response.status === 404) throw new CustomerDomainError('NOT_FOUND');
    if (!response.ok) throw new CustomerDomainError('SERVICE_UNAVAILABLE');
    const type = response.headers.get('content-type')?.split(';', 1)[0];
    if (!isProfilePhotoType(type) ||
      Number(response.headers.get('content-length')) > MAX_PROFILE_PHOTO_BYTES) {
      throw new CustomerDomainError('SERVICE_UNAVAILABLE');
    }
    const bytes = Buffer.from(await response.arrayBuffer());
    if (bytes.length > MAX_PROFILE_PHOTO_BYTES) throw new CustomerDomainError('SERVICE_UNAVAILABLE');
    return { bytes, type };
  }

  async write(path: string, photo: { bytes: Buffer; type: ProfilePhotoType }): Promise<void> {
    const response = await this.send(path, {
      method: 'POST',
      headers: { 'content-type': photo.type, 'content-length': String(photo.bytes.length), 'x-upsert': 'true', 'cache-control': 'max-age=0' },
      body: new Uint8Array(photo.bytes),
    });
    if (!response.ok) throw new CustomerDomainError('SERVICE_UNAVAILABLE');
  }

  async remove(path: string): Promise<void> {
    const response = await this.send(path, { method: 'DELETE' });
    if (!response.ok && response.status !== 404) throw new CustomerDomainError('SERVICE_UNAVAILABLE');
  }
}
