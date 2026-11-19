import {
  Injectable,
  ServiceUnavailableException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { normalizeInvitationEmail } from './owner-invitations.service.js';

export type CurrentAuthAccount = {
  id: string;
  email: string;
  confirmed: boolean;
};

@Injectable()
export class CurrentAuthAccountService {
  constructor(private readonly config: ConfigService) {}

  async getCurrentAccount(
    bearerToken: string,
    expectedUserId: string,
  ): Promise<CurrentAuthAccount> {
    const supabaseUrl = this.config.get<string>('SUPABASE_URL');
    const publishableKey = this.config.get<string>('SUPABASE_PUBLISHABLE_KEY');
    if (!supabaseUrl || !publishableKey) {
      throw this.authUnavailable();
    }

    let response: Response;
    try {
      const endpoint = new URL('/auth/v1/user', supabaseUrl);
      response = await fetch(endpoint, {
        method: 'GET',
        headers: {
          apikey: publishableKey,
          authorization: `Bearer ${bearerToken}`,
          accept: 'application/json',
        },
        signal: AbortSignal.timeout(5000),
      });
    } catch {
      throw this.authUnavailable();
    }
    if (!response.ok) throw this.authUnavailable();

    let account: unknown;
    try {
      account = await response.json();
    } catch {
      throw this.authUnavailable();
    }
    if (!account || typeof account !== 'object') throw this.authUnavailable();

    const record = account as Record<string, unknown>;
    if (record.id !== expectedUserId) throw this.authUnavailable();
    if (typeof record.email !== 'string') {
      return { id: expectedUserId, email: '', confirmed: false };
    }

    let email: string;
    try {
      email = normalizeInvitationEmail(record.email);
    } catch {
      return { id: expectedUserId, email: '', confirmed: false };
    }

    return {
      id: expectedUserId,
      email,
      confirmed: typeof record.email_confirmed_at === 'string'
        && record.email_confirmed_at.length > 0,
    };
  }

  private authUnavailable(): ServiceUnavailableException {
    return new ServiceUnavailableException({
      statusCode: 503,
      code: 'AUTH_UNAVAILABLE',
      message: 'Current account verification is unavailable',
    });
  }
}
