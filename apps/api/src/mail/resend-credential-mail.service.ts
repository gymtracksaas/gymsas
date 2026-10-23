import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';

/**
 * The application-owned credential mail adapter (GYM-79).
 *
 * The initial password is delivered by our API, not by the Auth provider's
 * mailer: Supabase Auth templates can carry links, tokens and `Data`, never a
 * password, and its `createUser` sends nothing. This adapter is therefore a
 * separate channel with its own server-only credential and sender identity
 * (owner decision D5b, recorded in
 * docs/security/gym-73-temporary-password-onboarding.md).
 *
 * The transport is the established one: a native `fetch` against the Resend
 * emails API with a server-only bearer key. No SDK dependency is added.
 *
 * The plaintext password is written into exactly one request body and nowhere
 * else. It is never logged, returned, stored or attached to an error. The
 * `Idempotency-Key` header is unique per identity and generation; Resend keeps
 * it for 24 hours and deduplicates the SAME request only. It is not a recovery
 * authority: a rotation issues a new generation, hence a new key.
 */

export type MailDeliveryOutcome =
  /** The provider accepted the send request. It does not claim inbox delivery. */
  | { readonly kind: 'sent' }
  /** The provider refused the request; nothing was sent. */
  | { readonly kind: 'rejected' }
  /** The request may or may not have reached the provider. */
  | { readonly kind: 'unknown' }
  /** The adapter has no verified sender, key or login URL configured. */
  | { readonly kind: 'unavailable' };

export type CredentialMail = {
  readonly to: string;
  readonly gymName: string;
  readonly temporaryPassword: string;
  readonly authUserId: string;
  readonly generation: number;
};

const REQUEST_TIMEOUT_MS = 10_000;
const DEFAULT_RESEND_URL = 'https://api.resend.com';

function escapeHtml(value: string): string {
  return value
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

export function buildCredentialMailContent(input: {
  gymName: string;
  temporaryPassword: string;
  loginUrl: string;
}): { readonly subject: string; readonly text: string; readonly html: string } {
  const gym = input.gymName.trim().length > 0 ? input.gymName.trim() : 'your gym';
  const subject = `Your Gymtrack staff sign-in for ${gym}`;
  const text = [
    `Your Gymtrack staff account for ${gym} is ready.`,
    '',
    `Sign in at: ${input.loginUrl}`,
    `Email: the address this message was sent to`,
    `Temporary password: ${input.temporaryPassword}`,
    '',
    'You must choose a new password the first time you sign in.',
    'This temporary password expires 72 hours after it was issued.',
    '',
    'If you did not expect this message, do not sign in and contact Gymtrack support.',
  ].join('\n');
  const html = [
    `<p>Your Gymtrack staff account for <strong>${escapeHtml(gym)}</strong> is ready.</p>`,
    `<p><a href="${escapeHtml(input.loginUrl)}">Sign in to Gymtrack</a></p>`,
    `<p>Temporary password: <code>${escapeHtml(input.temporaryPassword)}</code></p>`,
    '<p>You must choose a new password the first time you sign in. This temporary password expires 72 hours after it was issued.</p>',
    '<p>If you did not expect this message, do not sign in and contact Gymtrack support.</p>',
  ].join('\n');
  return { subject, text, html };
}

@Injectable()
export class ResendCredentialMailService {
  constructor(private readonly config: ConfigService) {}

  /** Configuration-only check: a missing value means no call is made. */
  isConfigured(): boolean {
    return Boolean(this.apiKey() && this.sender() && this.loginUrl());
  }

  async sendCredential(mail: CredentialMail): Promise<MailDeliveryOutcome> {
    const apiKey = this.apiKey();
    const sender = this.sender();
    const loginUrl = this.loginUrl();
    if (!apiKey || !sender || !loginUrl) return { kind: 'unavailable' };

    if (!loginUrl.startsWith('https://') && !loginUrl.startsWith('http://')) {
      return { kind: 'unavailable' };
    }

    const content = buildCredentialMailContent({
      gymName: mail.gymName,
      temporaryPassword: mail.temporaryPassword,
      loginUrl,
    });

    let response: Response;
    try {
      response = await fetch(new URL('/emails', this.apiBase()), {
        method: 'POST',
        headers: {
          authorization: `Bearer ${apiKey}`,
          'content-type': 'application/json',
          // Unique per (identity, generation). A rotation issues a new key.
          'idempotency-key': `gymtrack-initial-credential/${mail.authUserId}/${mail.generation}`,
        },
        body: JSON.stringify({
          from: sender,
          to: [mail.to],
          subject: content.subject,
          text: content.text,
          html: content.html,
        }),
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      });
    } catch {
      return { kind: 'unknown' };
    }

    if (response.status >= 500) return { kind: 'unknown' };
    // Every other non-2xx is a known refusal: no message was accepted.
    return response.ok ? { kind: 'sent' } : { kind: 'rejected' };
  }

  private apiKey(): string | undefined {
    const value = this.config.get<string>('RESEND_API_KEY');
    return value && value.trim().length > 0 ? value : undefined;
  }

  private sender(): string | undefined {
    const value = this.config.get<string>('MAIL_FROM');
    return value && value.trim().length > 0 ? value : undefined;
  }

  private loginUrl(): string | undefined {
    const value = this.config.get<string>('MAIL_LOGIN_URL');
    return value && value.trim().length > 0 ? value : undefined;
  }

  private apiBase(): string {
    const value = this.config.get<string>('RESEND_API_URL');
    return value && value.trim().length > 0
      ? value.trim()
      : DEFAULT_RESEND_URL;
  }
}
