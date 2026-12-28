import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { createHash, randomUUID } from 'node:crypto';
import { getActiveTelemetryRuntime } from '../telemetry/telemetry.runtime.js';
import { resolveGymtrackSupportWhatsapp } from './gymtrack-contact.js';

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

type CredentialMailRecipient = 'owner' | 'staff';

export type CredentialMail = {
  readonly recipient: CredentialMailRecipient;
  readonly to: string;
  readonly gymName: string;
  readonly temporaryPassword: string;
  readonly authUserId: string;
  readonly generation: number;
};

const REQUEST_TIMEOUT_MS = 10_000;
const DEFAULT_RESEND_URL = 'https://api.resend.com';
const RECOVERY_PAGE_PATH = '/reset-password';
const SUBJECT_GYM_NAME_LIMIT = 60;

type MailContent = { readonly subject: string; readonly text: string; readonly html: string };

function escapeHtml(value: string): string {
  return value
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

function subjectGymName(gym: string): string {
  const letters = [...gym];
  return letters.length > SUBJECT_GYM_NAME_LIMIT
    ? `${letters.slice(0, SUBJECT_GYM_NAME_LIMIT - 1).join('').trimEnd()}…`
    : gym;
}

const CREDENTIAL_MAIL_WORDS: Record<
  CredentialMailRecipient,
  {
    readonly subject: (gym: string) => string;
    readonly intro: (gym: string) => string;
    readonly lastSteps: readonly string[];
    readonly unexpected: string;
  }
> = {
  owner: {
    subject: (gym) => (gym ? `Votre espace Gymtrack pour ${gym} est prêt` : 'Votre espace Gymtrack est prêt'),
    intro: (gym) => (gym ? `L’espace de votre salle ${gym} est prêt.` : 'L’espace de votre salle est prêt.'),
    lastSteps: ['Créez votre premier site.'],
    unexpected: 'Vous n’attendiez pas ce message ? Ne vous connectez pas.',
  },
  staff: {
    subject: (gym) => (gym ? `Votre accès Gymtrack pour ${gym}` : 'Votre accès Gymtrack'),
    intro: (gym) => `${gym || 'Votre salle'} vous a créé un accès à Gymtrack.`,
    lastSteps: [],
    unexpected:
      'Vous n’attendiez pas ce message ? Ne vous connectez pas et prévenez le propriétaire de la salle.',
  },
};

export function buildCredentialMailContent(input: {
  recipient: CredentialMailRecipient;
  gymName: string;
  temporaryPassword: string;
  loginUrl: string;
  supportWhatsapp?: string | null;
}): MailContent {
  const words = CREDENTIAL_MAIL_WORDS[input.recipient];
  const gym = input.gymName.replace(/\s+/g, ' ').trim();
  const steps = [
    'Connectez-vous avec l’adresse e-mail qui a reçu ce message.',
    'Choisissez votre mot de passe. C’est obligatoire à la première connexion.',
    ...words.lastSteps,
  ];
  const expiry = 'Il expire 72 heures après sa création.';
  const contact =
    input.recipient === 'owner' ? resolveGymtrackSupportWhatsapp(input.supportWhatsapp) : null;
  const textLines = [
    words.intro(gym),
    '',
    `Adresse de connexion : ${input.loginUrl}`,
    `Mot de passe temporaire : ${input.temporaryPassword}`,
    expiry,
    '',
    'Pour commencer :',
    ...steps.map((step, index) => `${index + 1}. ${step}`),
    ...(contact
      ? ['', `Besoin d’aide ? Contactez GymTrack sur WhatsApp : ${contact.displayPhone}`]
      : []),
    '',
    words.unexpected,
  ];
  const text = textLines.join('\n');
  const loginUrl = escapeHtml(input.loginUrl);
  const htmlLines = [
    '<div lang="fr">',
    `<p>${words.intro(gym ? `<strong>${escapeHtml(gym)}</strong>` : '')}</p>`,
    `<p>Adresse de connexion : <a href="${loginUrl}">${loginUrl}</a></p>`,
    `<p>Mot de passe temporaire : <code>${escapeHtml(input.temporaryPassword)}</code><br>${expiry}</p>`,
    '<p><strong>Pour commencer :</strong></p>',
    `<ol>${steps.map((step) => `<li>${step}</li>`).join('')}</ol>`,
    `<p><a href="${loginUrl}" style="display:inline-block;padding:12px 20px;border-radius:8px;background:#047857;color:#ffffff;text-decoration:none">Se connecter à Gymtrack</a></p>`,
    ...(contact
      ? [
          `<p>Besoin d’aide ? Contactez GymTrack sur WhatsApp : <a href="${contact.href}">${escapeHtml(contact.displayPhone)}</a></p>`,
        ]
      : []),
    `<p>${words.unexpected}</p>`,
    '</div>',
  ];
  const html = htmlLines.join('\n');
  return { subject: words.subject(subjectGymName(gym)), text, html };
}

function buildPasswordRecoveryContent(recoveryUrl: string): MailContent {
  const subject = 'Reset your Gymtrack password';
  const text = [
    'Reset your Gymtrack password.',
    '',
    `Choose a new password: ${recoveryUrl}`,
    '',
    'This link is valid for 1 hour and works once.',
    'If you did not ask for this, ignore this email.',
  ].join('\n');
  const html = [
    '<p>Reset your <strong>Gymtrack</strong> password.</p>',
    `<p><a href="${escapeHtml(recoveryUrl)}" style="display:inline-block;padding:12px 20px;border-radius:8px;background:#111111;color:#ffffff;text-decoration:none">Choose a new password</a></p>`,
    '<p>This link is valid for 1 hour and works once.</p>',
    '<p>If you did not ask for this, ignore this email.</p>',
  ].join('\n');
  return { subject, text, html };
}

function buildPendingCredentialNoticeContent(): MailContent {
  const subject = 'Your Gymtrack password reset request';
  const text = [
    'Your Gymtrack account still uses a temporary password.',
    '',
    'Ask your gym owner or Gymtrack for a new temporary password.',
    '',
    'If you did not ask for this, ignore this email.',
  ].join('\n');
  const html = [
    '<p>Your <strong>Gymtrack</strong> account still uses a temporary password.</p>',
    '<p>Ask your gym owner or Gymtrack for a new temporary password.</p>',
    '<p>If you did not ask for this, ignore this email.</p>',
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
    return this.send(
      mail.to,
      (loginUrl) =>
        buildCredentialMailContent({
          recipient: mail.recipient,
          gymName: mail.gymName,
          temporaryPassword: mail.temporaryPassword,
          loginUrl,
          supportWhatsapp: this.supportWhatsapp(),
        }),
      `gymtrack-initial-credential/${mail.authUserId}/${mail.generation}`,
    );
  }

  async sendPasswordRecovery(mail: {
    readonly to: string;
    readonly tokenHash: string;
  }): Promise<MailDeliveryOutcome> {
    return this.send(
      mail.to,
      (loginUrl) => {
        const recoveryUrl = new URL(RECOVERY_PAGE_PATH, loginUrl);
        recoveryUrl.hash = mail.tokenHash;
        return buildPasswordRecoveryContent(recoveryUrl.toString());
      },
      `gymtrack-password-recovery/${createHash('sha256').update(mail.tokenHash).digest('hex')}`,
    );
  }

  async sendPendingCredentialNotice(mail: { readonly to: string }): Promise<MailDeliveryOutcome> {
    return this.send(
      mail.to,
      () => buildPendingCredentialNoticeContent(),
      `gymtrack-pending-credential-notice/${randomUUID()}`,
    );
  }

  private async send(
    to: string,
    build: (loginUrl: string) => MailContent,
    idempotencyKey: string,
  ): Promise<MailDeliveryOutcome> {
    const apiKey = this.apiKey();
    const sender = this.sender();
    const loginUrl = this.loginUrl();
    if (!apiKey || !sender || !loginUrl) return this.delivery({ kind: 'unavailable' });

    if (!loginUrl.startsWith('https://') && !loginUrl.startsWith('http://')) {
      return this.delivery({ kind: 'unavailable' });
    }

    const content = build(loginUrl);

    let response: Response;
    try {
      response = await fetch(new URL('/emails', this.apiBase()), {
        method: 'POST',
        headers: {
          authorization: `Bearer ${apiKey}`,
          'content-type': 'application/json',
          'idempotency-key': idempotencyKey,
        },
        body: JSON.stringify({
          from: sender,
          to: [to],
          subject: content.subject,
          text: content.text,
          html: content.html,
        }),
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      });
    } catch {
      return this.delivery({ kind: 'unknown' });
    }

    if (response.status >= 500) return this.delivery({ kind: 'unknown' });
    // Every other non-2xx is a known refusal: no message was accepted.
    return this.delivery(response.ok ? { kind: 'sent' } : { kind: 'rejected' });
  }

  private delivery(outcome: MailDeliveryOutcome): MailDeliveryOutcome {
    if (outcome.kind !== 'sent') {
      try {
        getActiveTelemetryRuntime()?.reportMailFailure?.(outcome.kind);
      } catch {}
    }
    return outcome;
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

  private supportWhatsapp(): string | undefined {
    const value = this.config.get<string>('GYMTRACK_WHATSAPP_PHONE');
    return value && value.trim().length > 0 ? value.trim() : undefined;
  }

  private apiBase(): string {
    const value = this.config.get<string>('RESEND_API_URL');
    return value && value.trim().length > 0
      ? value.trim()
      : DEFAULT_RESEND_URL;
  }
}
