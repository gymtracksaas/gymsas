import type { ConfigService } from '@nestjs/config';
import { CustomerDomainError } from '../customer-domain/errors/customer-domain.error.js';
import type { AuthenticatedUser } from './auth-user.js';

export function isPasswordInput(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0 && value.length <= 1024;
}

function signedInUserId(result: unknown): string | null {
  if (!result || typeof result !== 'object' || !('user' in result)) return null;
  const { user } = result;
  if (!user || typeof user !== 'object' || !('id' in user)) return null;
  return typeof user.id === 'string' ? user.id : null;
}

export async function verifyPassword(config: ConfigService, user: AuthenticatedUser, password: string): Promise<void> {
  if (!user.email) throw new CustomerDomainError('REAUTH_REQUIRED');
  const endpoint = new URL('/auth/v1/token?grant_type=password', config.getOrThrow<string>('SUPABASE_URL'));
  const response = await fetch(endpoint, {
    method: 'POST', redirect: 'error', cache: 'no-store', signal: AbortSignal.timeout(8000),
    headers: { apikey: config.getOrThrow<string>('SUPABASE_PUBLISHABLE_KEY'), 'Content-Type': 'application/json' },
    body: JSON.stringify({ email: user.email, password }),
  }).catch(() => { throw new CustomerDomainError('SERVICE_UNAVAILABLE'); });
  if (response.status === 400 || response.status === 401 || response.status === 403) throw new CustomerDomainError('REAUTH_REQUIRED');
  if (!response.ok) throw new CustomerDomainError('SERVICE_UNAVAILABLE');
  const result: unknown = await response.json().catch(() => {
    throw new CustomerDomainError('SERVICE_UNAVAILABLE');
  });
  if (signedInUserId(result) !== user.id) throw new CustomerDomainError('REAUTH_REQUIRED');
}
