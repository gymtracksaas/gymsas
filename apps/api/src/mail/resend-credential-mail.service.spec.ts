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
    expect(body['subject']).toContain('Atlas Gym');
    expect(body['text']).toContain(PASSWORD);
    expect(body['text']).toContain('https://app.example.ma/login');
    expect(body['text']).toContain('expires 72 hours');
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

  it('escapes gym text in the html body', () => {
    const content = buildCredentialMailContent({
      gymName: '<script>alert(1)</script>',
      temporaryPassword: PASSWORD,
      loginUrl: 'https://app.example.ma/login',
    });
    expect(content.html).not.toContain('<script>');
    expect(content.html).toContain('&lt;script&gt;');
  });
});
