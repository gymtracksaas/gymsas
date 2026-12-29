import { ConfigService } from '@nestjs/config';
import { setActiveTelemetryRuntime, type TelemetryRuntime } from '../telemetry/telemetry.runtime.js';

import {
  ResendCredentialMailService,
  buildCredentialMailContent,
} from './resend-credential-mail.service.js';

const PASSWORD = 'synthetic-initial-password-1234';

function configured(overrides: Record<string, string> = {}): ResendCredentialMailService {
  return new ResendCredentialMailService(
    new ConfigService({
      RESEND_API_KEY: 'server-only-mail-key',
      MAIL_FROM: 'Gymtrack <owners@example.ma>',
      MAIL_LOGIN_URL: 'https://app.example.ma/login',
      ...overrides,
    }),
  );
}

const MAIL = {
  recipient: 'owner' as const,
  to: 'salma@example.ma',
  gymName: 'Atlas Gym',
  temporaryPassword: PASSWORD,
  authUserId: '11111111-1111-4111-8111-111111111111',
  generation: 1,
};

describe('the application credential mail adapter', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    setActiveTelemetryRuntime(undefined);
  });

  it('reports only failed delivery outcomes and keeps logging failures away from the result', async () => {
    const reportMailFailure = vi.fn();
    setActiveTelemetryRuntime({
      reportUnexpectedError: vi.fn(),
      traceDatabaseOperation: async (_operation, work) => work(() => {}),
      reportMailFailure,
    } satisfies TelemetryRuntime);
    vi.stubGlobal('fetch', vi.fn(async () => new Response('private provider reply', { status: 400 })));
    await expect(configured().sendCredential(MAIL)).resolves.toEqual({ kind: 'rejected' });
    vi.stubGlobal('fetch', vi.fn(async () => new Response('private provider reply', { status: 500 })));
    await expect(configured().sendCredential(MAIL)).resolves.toEqual({ kind: 'unknown' });
    await expect(configured({ RESEND_API_KEY: '' }).sendCredential(MAIL)).resolves.toEqual({ kind: 'unavailable' });
    vi.stubGlobal('fetch', vi.fn(async () => new Response('{}', { status: 200 })));
    await expect(configured().sendCredential(MAIL)).resolves.toEqual({ kind: 'sent' });
    expect(reportMailFailure.mock.calls).toEqual([['rejected'], ['unknown'], ['unavailable']]);
    reportMailFailure.mockImplementation(() => { throw new Error('private telemetry failure'); });
    vi.stubGlobal('fetch', vi.fn(async () => new Response('private provider reply', { status: 400 })));
    await expect(configured().sendCredential(MAIL)).resolves.toEqual({ kind: 'rejected' });
  });

  it('is unavailable without its own sender, key and login URL', async () => {
    for (const key of ['RESEND_API_KEY', 'MAIL_FROM', 'MAIL_LOGIN_URL']) {
      const service = configured({ [key]: '' });
      expect(service.isConfigured()).toBe(false);
      await expect(service.sendCredential(MAIL)).resolves.toEqual({
        kind: 'unavailable',
      });
    }
  });

  it('sends one targeted message with a per-generation idempotency key', async () => {
    const fetchMock = vi.fn(async () => new Response(JSON.stringify({ id: 'email-1' }), { status: 200 }));
    vi.stubGlobal('fetch', fetchMock);

    await expect(configured().sendCredential(MAIL)).resolves.toEqual({ kind: 'sent' });

    const [url, init] = fetchMock.mock.calls[0] as unknown as [URL, RequestInit];
    expect(url.toString()).toBe('https://api.resend.com/emails');
    expect(init.method).toBe('POST');
    const headers = init.headers as Record<string, string>;
    expect(headers['authorization']).toBe('Bearer server-only-mail-key');
    expect(headers['idempotency-key']).toBe(
      `gymtrack-initial-credential/${MAIL.authUserId}/${MAIL.generation}`,
    );
    const body = JSON.parse(init.body as string) as Record<string, unknown>;
    expect(body['from']).toBe('Gymtrack <owners@example.ma>');
    expect(body['to']).toEqual(['salma@example.ma']);
    expect(body['subject']).toBe('Votre espace Gymtrack pour Atlas Gym est prêt');
    expect(body['text']).toContain(PASSWORD);
    expect(body['text']).toContain('https://app.example.ma/login');
    expect(body['html']).toContain(PASSWORD);
    for (const [name, value] of Object.entries({ ...body, ...headers })) {
      if (name !== 'text' && name !== 'html') expect(JSON.stringify(value), name).not.toContain(PASSWORD);
    }
  });

  it('distinguishes a known refusal from an unknown outcome without reading the body', async () => {
    for (const [status, expected] of [
      [400, 'rejected'],
      [422, 'rejected'],
      [429, 'rejected'],
      [500, 'unknown'],
      [503, 'unknown'],
    ] as const) {
      vi.stubGlobal('fetch', vi.fn(async () => new Response('raw provider detail', { status })));
      await expect(configured().sendCredential(MAIL)).resolves.toEqual({ kind: expected });
    }
    vi.stubGlobal('fetch', vi.fn(async () => { throw new Error('network'); }));
    await expect(configured().sendCredential(MAIL)).resolves.toEqual({ kind: 'unknown' });
  });

  it('never puts the credential in a returned outcome or an error message', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response('raw provider detail', { status: 400 })));
    const outcome = await configured().sendCredential(MAIL);
    expect(JSON.stringify(outcome)).not.toContain(PASSWORD);
    expect(JSON.stringify(outcome)).not.toContain('server-only-mail-key');
    expect(JSON.stringify(outcome)).not.toContain('raw provider detail');
  });

  it('links recovery to the configured origin with the secret in the fragment only', async () => {
    const fetchMock = vi.fn(async () => new Response('{}', { status: 200 }));
    vi.stubGlobal('fetch', fetchMock);

    await expect(configured().sendPasswordRecovery({
      to: 'salma@example.ma',
      tokenHash: 'synthetic-recovery-secret',
    })).resolves.toEqual({ kind: 'sent' });

    const [, init] = fetchMock.mock.calls[0] as unknown as [URL, RequestInit];
    const headers = init.headers as Record<string, string>;
    expect(headers['idempotency-key']).toMatch(/^gymtrack-password-recovery\/[0-9a-f]{64}$/);
    const body = JSON.parse(init.body as string) as Record<string, string>;
    expect(body['text']).toContain('https://app.example.ma/reset-password#synthetic-recovery-secret');
    expect(body['html']).toContain('href="https://app.example.ma/reset-password#synthetic-recovery-secret"');
    expect(body['text']).toContain('This link is valid for 1 hour and works once.');
    expect(body['text']).toContain('If you did not ask for this, ignore this email.');
  });

  const build = (recipient: 'owner' | 'staff', gymName = 'Atlas Gym') =>
    buildCredentialMailContent({
      recipient,
      gymName,
      temporaryPassword: PASSWORD,
      loginUrl: 'https://app.example.ma/login',
    });

  it('tells a new owner that the gym is ready and what to do first', () => {
    const { subject, text, html } = build('owner');
    expect(subject).toBe('Votre espace Gymtrack pour Atlas Gym est prêt');
    expect(text.split('\n')).toEqual([
      'L’espace de votre salle Atlas Gym est prêt.',
      '',
      'Adresse de connexion : https://app.example.ma/login',
      `Mot de passe temporaire : ${PASSWORD}`,
      'Il expire 72 heures après sa création.',
      '',
      'Pour commencer :',
      '1. Connectez-vous avec l’adresse e-mail qui a reçu ce message.',
      '2. Choisissez votre mot de passe. C’est obligatoire à la première connexion.',
      '3. Créez votre premier site.',
      '',
      'Vous n’attendiez pas ce message ? Ne vous connectez pas.',
    ]);
    expect(`${subject}${text}${html}`).not.toMatch(/staff|équipe|support/i);
  });

  it('tells a staff member which gym created the access and whom to ask', () => {
    const { subject, text } = build('staff');
    expect(subject).toBe('Votre accès Gymtrack pour Atlas Gym');
    expect(text).toContain('Atlas Gym vous a créé un accès à Gymtrack.');
    expect(text).toContain('Ne vous connectez pas et prévenez le propriétaire de la salle.');
    expect(text).toContain('Il expire 72 heures après sa création.');
    expect(text).not.toContain('premier site');
  });

  it('says the same thing in the text and html versions, and never puts the password in the subject', () => {
    const gym = `<b>A&B</b> "Fit" l'Atlas`;
    const escapedGym = '&lt;b&gt;A&amp;B&lt;/b&gt; &quot;Fit&quot; l&#39;Atlas';
    const loginUrl = 'https://app.example.ma/login';
    for (const recipient of ['owner', 'staff'] as const) {
      const { subject, text, html } = build(recipient, gym);
      expect(text).toContain(gym);
      expect(html).not.toContain(gym);
      for (const line of text.split('\n').filter(Boolean)) {
        const shown = line
          .replace(/^\d\. /, '')
          .replace(gym, `<strong>${escapedGym}</strong>`)
          .replace(PASSWORD, `<code>${PASSWORD}</code>`)
          .replace(loginUrl, `<a href="${loginUrl}">${loginUrl}</a>`);
        expect(html, recipient).toContain(shown);
      }
      expect(subject).toContain(gym);
      expect(subject).not.toContain(PASSWORD);
    }
  });

  it('stays readable without a gym name and with a very long one', () => {
    expect(build('owner', '  ')).toMatchObject({
      subject: 'Votre espace Gymtrack est prêt',
      text: expect.stringContaining('L’espace de votre salle est prêt.'),
      html: expect.stringContaining('<p>L’espace de votre salle est prêt.</p>'),
    });
    expect(build('staff', '')).toMatchObject({
      subject: 'Votre accès Gymtrack',
      text: expect.stringContaining('Votre salle vous a créé un accès à Gymtrack.'),
      html: expect.stringContaining('<p>Votre salle vous a créé un accès à Gymtrack.</p>'),
    });
    const long = build('owner', `Atlas\r\n${'x'.repeat(140)}`);
    expect(long.subject).toBe(`Votre espace Gymtrack pour Atlas ${'x'.repeat(53)}… est prêt`);
    expect(long.text).toContain(`Atlas ${'x'.repeat(140)}`);
  });

  it('names the configured GymTrack WhatsApp contact in the owner first sign-in email only', () => {
    const ownerMail = buildCredentialMailContent({
      recipient: 'owner',
      gymName: 'Atlas Gym',
      temporaryPassword: PASSWORD,
      loginUrl: 'https://app.example.ma/login',
      supportWhatsapp: '+212612345678',
    });
    expect(ownerMail.text).toContain(
      'Besoin d’aide ? Contactez GymTrack sur WhatsApp : +212 6 12 34 56 78',
    );
    expect(ownerMail.html).toContain(
      '<p>Besoin d’aide ? Contactez GymTrack sur WhatsApp : <a href="https://wa.me/212612345678">+212 6 12 34 56 78</a></p>',
    );

    const staffMail = buildCredentialMailContent({
      recipient: 'staff',
      gymName: 'Atlas Gym',
      temporaryPassword: PASSWORD,
      loginUrl: 'https://app.example.ma/login',
      supportWhatsapp: '+212612345678',
    });
    expect(staffMail.text).not.toContain('WhatsApp');
    expect(staffMail.html).not.toContain('wa.me');

    const invalidContact = buildCredentialMailContent({
      recipient: 'owner',
      gymName: 'Atlas Gym',
      temporaryPassword: PASSWORD,
      loginUrl: 'https://app.example.ma/login',
      supportWhatsapp: 'not-a-phone',
    });
    expect(invalidContact.text).not.toContain('WhatsApp');
  });

  it('forwards GYMTRACK_WHATSAPP_PHONE from ConfigService when sending an owner credential email', async () => {
    const fetchMock = vi.fn(async () => new Response('{"id":"email-2"}', { status: 200 }));
    vi.stubGlobal('fetch', fetchMock);
    const service = configured({ GYMTRACK_WHATSAPP_PHONE: '0612345678' });

    await expect(
      service.sendCredential({
        recipient: 'owner',
        to: 'owner@example.ma',
        gymName: 'Atlas Gym',
        temporaryPassword: PASSWORD,
        authUserId: 'user-whatsapp',
        generation: 1,
      }),
    ).resolves.toEqual({ kind: 'sent' });

    const [, init] = fetchMock.mock.calls[0] as unknown as [URL, RequestInit];
    const body = JSON.parse(init.body as string) as Record<string, string>;
    expect(body['text']).toContain('+212 6 12 34 56 78');
    expect(body['html']).toContain('href="https://wa.me/212612345678"');
  });
});
