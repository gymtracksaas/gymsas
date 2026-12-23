import { type INestApplication, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Test } from '@nestjs/testing';
import postgres from 'postgres';
import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { AuthAdminService } from '../src/auth-admin/auth-admin.service.js';
import { DatabaseService } from '../src/database/database.service.js';
import { ResendCredentialMailService } from '../src/mail/resend-credential-mail.service.js';
import { PasswordRecoveryController } from '../src/password-recovery/password-recovery.controller.js';
import { PasswordRecoveryService } from '../src/password-recovery/password-recovery.service.js';
import {
  customerFixture,
  expectDatabaseCode,
  startCustomerPostgres,
  type CustomerPostgresHarness,
} from './support/customer-postgres-harness.js';

const PROVIDER = 'http://provider.invalid';
const MAIL = 'http://mail.invalid';
const APP_ORIGIN = 'https://app.example.ma';
const RELAY_SECRET = 'synthetic-relay-secret';
const OLD_PASSWORD = 'old-synthetic-password';
const NEW_PASSWORD = 'new-synthetic-password';

const {
  atlas,
  provisioningOrg,
  dualUser,
  atlasOwner,
  atlasManager,
  zeroSiteManager,
  platformOnly,
  revokedManager,
  suspendedOwner,
  provisioningOwner,
} = customerFixture;

type Account = {
  readonly id: string;
  password: string;
  bannedUntil?: string;
  secret?: string;
};

type SentMail = { to: string; subject: string; text: string; html: string };

function createFakeProvider() {
  const accounts = new Map<string, Account>();
  const sessions = new Map<string, Account>();
  const mails: SentMail[] = [];
  const signOuts: string[] = [];
  let sequence = 0;
  const state = {
    mail: 'accept' as 'accept' | 'refuse' | 'timeout',
    passwordWrite: 'accept' as 'accept' | 'refuse' | 'timeout',
    generation: Promise.resolve(),
  };

  const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status });

  async function handle(input: string | URL, init?: RequestInit): Promise<Response> {
    const url = new URL(input);
    const body = typeof init?.body === 'string' ? JSON.parse(init.body) : {};
    const bearer = new Headers(init?.headers).get('authorization')?.replace('Bearer ', '') ?? '';
    if (url.origin === MAIL) {
      if (state.mail === 'timeout') throw new Error('mail timeout');
      if (state.mail === 'refuse') return json(422, {});
      mails.push({ to: body.to[0], subject: body.subject, text: body.text, html: body.html });
      return json(200, { id: 'synthetic-mail' });
    }
    if (url.pathname === '/auth/v1/admin/generate_link') {
      await state.generation;
      const account = accounts.get(body.email);
      if (!account) return json(404, { error_code: 'user_not_found' });
      sequence += 1;
      account.secret = `synthetic-recovery-secret-${sequence}`;
      return json(200, {
        id: account.id,
        hashed_token: account.secret,
        ...(account.bannedUntil ? { banned_until: account.bannedUntil } : {}),
      });
    }
    if (url.pathname === '/auth/v1/verify') {
      const account = [...accounts.values()].find((entry) => entry.secret === body.token_hash);
      if (!account) return json(403, { error_code: 'otp_expired' });
      account.secret = undefined;
      sequence += 1;
      const accessToken = `synthetic-session-${sequence}`;
      sessions.set(accessToken, account);
      return json(200, { access_token: accessToken, user: { id: account.id } });
    }
    const account = sessions.get(bearer);
    if (!account) return json(401, {});
    if (url.pathname === '/auth/v1/logout') {
      signOuts.push(url.searchParams.get('scope') ?? '');
      sessions.delete(bearer);
      return new Response(null, { status: 204 });
    }
    if (state.passwordWrite === 'timeout') throw new Error('provider timeout');
    if (state.passwordWrite === 'refuse') return json(422, { error_code: 'weak_password' });
    if (body.password === account.password) return json(422, { error_code: 'same_password' });
    account.password = body.password;
    return json(200, { id: account.id });
  }

  return { accounts, mails, signOuts, state, handle };
}

describe('password recovery against real PostgreSQL', () => {
  let harness: CustomerPostgresHarness;
  let runtime: ReturnType<typeof postgres>;
  let apps: INestApplication[];
  let services: PasswordRecoveryService[];
  let deliverSpies: { mock: { results: { value?: unknown }[] } }[] = [];
  let provider: ReturnType<typeof createFakeProvider>;

  const emails = {
    active: 'owner@example.ma',
    platform: 'platform@example.ma',
    completed: 'completed@example.ma',
    provisioning: 'provisioning@example.ma',
    pending: 'pending@example.ma',
    revokedMembership: 'revoked@example.ma',
    revokedGate: 'revoked-gate@example.ma',
    disabled: 'disabled@example.ma',
    unknown: 'nobody@example.ma',
  };

  async function instance(database: DatabaseService) {
    const config = new ConfigService({
      SUPABASE_URL: PROVIDER,
      SUPABASE_SECRET_KEY: 'sb_secret_synthetic',
      RESEND_API_KEY: 'synthetic-mail-key',
      RESEND_API_URL: MAIL,
      MAIL_FROM: 'Gymtrack <no-reply@example.ma>',
      MAIL_LOGIN_URL: `${APP_ORIGIN}/login`,
      DEMO_REQUEST_RELAY_SECRET: RELAY_SECRET,
    });
    const module = await Test.createTestingModule({
      controllers: [PasswordRecoveryController],
      providers: [
        PasswordRecoveryService,
        AuthAdminService,
        ResendCredentialMailService,
        { provide: DatabaseService, useValue: database },
        { provide: ConfigService, useValue: config },
      ],
    }).compile();
    const app = module.createNestApplication();
    await app.init();
    return { app, service: module.get(PasswordRecoveryService) };
  }

  async function insertGate(
    authUserId: string,
    state: 'change_required' | 'completed' | 'revoked',
    organizationId: string = atlas,
  ) {
    const issued = new Date(Date.now() - 3_600_000);
    await harness.admin`INSERT INTO private.credential_gates
      (auth_user_id, generation, state, organization_id, issued_at, expires_at, invalid_before,
        completed_at, revoked_at)
      VALUES (${authUserId}, 1, ${state}, ${organizationId}, ${issued},
        ${new Date(issued.getTime() + 72 * 3_600_000)}, ${issued},
        ${state === 'completed' ? issued : null}, ${state === 'revoked' ? issued : null})`;
  }

  async function gate(authUserId: string) {
    const [row] = await harness.admin`SELECT * FROM private.credential_gates
      WHERE auth_user_id = ${authUserId}`;
    return row;
  }

  const ask = (email: string, index = 0, headers: Record<string, string> = {}) =>
    request(apps[index].getHttpServer()).post('/password-recovery').set(headers).send({ email });

  const complete = (secret: string, newPassword = NEW_PASSWORD, index = 0) =>
    request(apps[index].getHttpServer())
      .post('/password-recovery/complete')
      .send({ secret, newPassword });

  const delivered = () =>
    Promise.all(
      deliverSpies.flatMap((spy) => spy.mock.results.map((result) => result.value)),
    );

  async function mailedSecret(email: string): Promise<string> {
    await ask(email).expect(202);
    await delivered();
    const link = provider.mails.at(-1)?.text.match(/https:\/\/\S+/)?.[0];
    if (!link) throw new Error('No recovery link was mailed');
    return new URL(link).hash.slice(1);
  }

  beforeAll(async () => {
    harness = await startCustomerPostgres({ isolation: 'template', runtimeConnections: 2 });
    runtime = postgres({
      host: '127.0.0.1',
      port: harness.port,
      database: harness.databaseName,
      user: 'gymtrack_runtime',
      max: 1,
      onnotice: () => {},
    });
    await insertGate(atlasManager, 'change_required');
    await insertGate(zeroSiteManager, 'completed');
    await insertGate(dualUser, 'revoked');
    await insertGate(provisioningOwner, 'completed', provisioningOrg);
    const created = [
      await instance(harness.runtimeDatabases[0]),
      await instance(harness.runtimeDatabases[1]),
    ];
    apps = created.map((entry) => entry.app);
    services = created.map((entry) => entry.service);
  });

  afterAll(async () => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    await Promise.all((apps ?? []).map((app) => app.close()));
    await runtime?.end({ timeout: 5 });
    await harness?.close();
  });

  beforeEach(async () => {
    vi.restoreAllMocks();
    provider = createFakeProvider();
    for (const [email, id] of [
      [emails.active, atlasOwner],
      [emails.platform, platformOnly],
      [emails.completed, zeroSiteManager],
      [emails.provisioning, provisioningOwner],
      [emails.pending, atlasManager],
      [emails.revokedMembership, revokedManager],
      [emails.revokedGate, dualUser],
      [emails.disabled, suspendedOwner],
    ]) {
      provider.accounts.set(email, { id, password: OLD_PASSWORD });
    }
    const disabled = provider.accounts.get(emails.disabled);
    if (disabled) disabled.bannedUntil = '2999-01-01T00:00:00Z';
    vi.stubGlobal('fetch', provider.handle);
    deliverSpies = services.map((service) => vi.spyOn(service, 'deliver'));
    await harness.admin`DELETE FROM private.demo_request_rate_limits`;
  });

  it('gives every account the same answer and mails only the allowed ones', async () => {
    const answers: { body: unknown; headers: Record<string, string | undefined> }[] = [];
    for (const email of Object.values(emails)) {
      await harness.admin`DELETE FROM private.demo_request_rate_limits`;
      const response = await ask(email).expect(202);
      const headers: Record<string, string | undefined> = {
        ...response.headers,
        date: undefined,
      };
      answers.push({ body: response.body, headers });
      await delivered();
    }
    for (const answer of answers) expect(answer).toEqual(answers[0]);
    expect(answers[0].body).toEqual({ status: 'accepted' });
    expect(answers[0].headers['cache-control']).toBe('no-store');

    const links = provider.mails.filter((mail) => mail.text.includes('https://'));
    expect(links.map((mail) => mail.to).sort()).toEqual(
      [emails.active, emails.completed, emails.platform, emails.provisioning].sort(),
    );
    const notices = provider.mails.filter((mail) => !mail.text.includes('https://'));
    expect(notices.map((mail) => mail.to)).toEqual([emails.pending]);
    expect(notices[0].text).toContain('new temporary password');
    expect(notices[0].html).not.toContain('href');
  });

  it('answers before the account lookup and builds the link from the configured address', async () => {
    let release: () => void = () => {};
    provider.state.generation = new Promise<void>((resolve) => {
      release = resolve;
    });
    await ask(` ${emails.active.toUpperCase()} `, 0, {
      Host: 'attacker.example',
      'X-Forwarded-Host': 'attacker.example',
    }).expect(202);
    expect(provider.mails).toEqual([]);
    release();
    await delivered();

    const [mail] = provider.mails;
    expect(mail.to).toBe(emails.active);
    expect(mail.text).toContain(`${APP_ORIGIN}/reset-password#synthetic-recovery-secret-`);
    expect(mail.text).toContain('This link is valid for 1 hour and works once.');
    expect(`${mail.text}${mail.html}`).not.toContain('attacker.example');
  });

  it('keeps the same answer when the mail service refuses or times out, and records it', async () => {
    const logged = vi.spyOn(Logger.prototype, 'error').mockImplementation(() => {});
    for (const [mail, code] of [['refuse', 'MAIL_REJECTED'], ['timeout', 'MAIL_UNKNOWN']] as const) {
      provider.state.mail = mail;
      await ask(emails.active).expect(202, { status: 'accepted' });
      await delivered();
      expect(logged).toHaveBeenCalledWith(`password recovery: ${code}`);
    }
    expect(JSON.stringify(logged.mock.calls)).not.toContain(emails.active);
  });

  it('shares the per-email limit across two instances for known and unknown addresses', async () => {
    for (const email of [emails.active, emails.unknown]) {
      await ask(email, 0).expect(202);
      await ask(email, 1).expect(202);
      await ask(email, 0).expect(202);
      const refused = await ask(email, 1).expect(429);
      expect(refused.body).toEqual({
        statusCode: 429,
        code: 'RATE_LIMITED',
        message: 'Too many attempts',
      });
      expect(refused.headers['retry-after']).toBeUndefined();
    }
    await delivered();
  });

  it('limits one network address and ignores an address header without the relay secret', async () => {
    const attempt = async (index: number, headers: Record<string, string>) => {
      const statuses = [];
      for (let number = 0; number < 11; number += 1) {
        const response = await ask(`person${index}-${number}@example.ma`, number % 2, headers);
        statuses.push(response.status);
      }
      await delivered();
      return statuses;
    };
    const relayed = await attempt(1, {
      'x-gymtrack-demo-relay-secret': RELAY_SECRET,
      'x-gymtrack-demo-client-address': '203.0.113.20',
    });
    expect(relayed).toEqual([...Array<number>(10).fill(202), 429]);
    await ask('other@example.ma', 0, {
      'x-gymtrack-demo-relay-secret': RELAY_SECRET,
      'x-gymtrack-demo-client-address': '203.0.113.21',
    }).expect(202);

    const spoofed = await attempt(2, { 'x-gymtrack-demo-client-address': '203.0.113.22' });
    const again = await ask('person3@example.ma', 0, {
      'x-gymtrack-demo-client-address': '203.0.113.23',
    });
    expect(spoofed.at(-1)).toBe(429);
    expect(again.status).toBe(429);
    await delivered();
  });

  it('refuses every address once the total is reached and raises an alert', async () => {
    const logged = vi.spyOn(Logger.prototype, 'error').mockImplementation(() => {});
    await harness.admin`INSERT INTO private.demo_request_rate_limits
      (bucket_key, window_started_at, request_count, updated_at)
      VALUES ('password-recovery:total', now(), 100000, now())`;
    await ask(emails.active).expect(429);
    await ask(emails.unknown, 1).expect(429);
    expect(logged).toHaveBeenCalledWith('password recovery: TOTAL_LIMIT_REACHED');
    expect(provider.mails).toEqual([]);
  });

  it('changes the password once, ends sessions and moves only the cut-off time', async () => {
    const before = await gate(zeroSiteManager);
    const secret = await mailedSecret(emails.completed);
    const response = await complete(secret, NEW_PASSWORD, 1).expect(200);

    expect(response.body).toEqual({ status: 'changed' });
    expect(response.headers['cache-control']).toBe('no-store');
    expect(response.headers['set-cookie']).toBeUndefined();
    expect(provider.accounts.get(emails.completed)?.password).toBe(NEW_PASSWORD);
    expect(provider.signOuts).toEqual(['global']);
    const after = await gate(zeroSiteManager);
    expect(after.invalid_before.getTime()).toBeGreaterThan(before.invalid_before.getTime());
    expect({ ...after, invalid_before: before.invalid_before }).toEqual(before);
    await complete(secret).expect(410);
  });

  it('accepts only the newest link and refuses altered or unknown secrets', async () => {
    const first = await mailedSecret(emails.active);
    const second = await mailedSecret(emails.active);
    for (const secret of [first, `${second}x`, 'short', '../../etc/passwd-and-more']) {
      const response = await complete(secret).expect(410);
      expect(response.body.code).toBe('LINK_INVALID');
    }
    expect(provider.accounts.get(emails.active)?.password).toBe(OLD_PASSWORD);
    await complete(second).expect(200);
  });

  it('checks the password rule before the link is used', async () => {
    const secret = await mailedSecret(emails.active);
    for (const password of ['short', '        ', 'é'.repeat(37), 'a'.repeat(73)]) {
      const response = await complete(secret, password).expect(400);
      expect(response.body.code).toBe('PASSWORD_POLICY_REJECTED');
    }
    await complete(secret).expect(200);
  });

  it('refuses a pending account that obtained a link directly from the provider', async () => {
    const account = provider.accounts.get(emails.pending);
    if (account) account.secret = 'synthetic-provider-direct-secret';
    const before = await gate(atlasManager);
    const response = await complete('synthetic-provider-direct-secret').expect(410);
    expect(response.body.code).toBe('LINK_INVALID');
    expect(account?.password).toBe(OLD_PASSWORD);
    expect(provider.signOuts).toEqual(['local']);
    expect(await gate(atlasManager)).toEqual(before);
  });

  it('checks access again when the password is changed', async () => {
    const secret = await mailedSecret(emails.active);
    await insertGate(atlasOwner, 'revoked');
    try {
      await complete(secret).expect(410);
    } finally {
      await harness.admin`DELETE FROM private.credential_gates WHERE auth_user_id = ${atlasOwner}`;
    }
    expect(provider.accounts.get(emails.active)?.password).toBe(OLD_PASSWORD);
  });

  it('never claims success when the provider refuses or does not answer', async () => {
    const same = await mailedSecret(emails.active);
    const repeated = await complete(same, OLD_PASSWORD).expect(422);
    expect(repeated.body.code).toBe('SAME_PASSWORD');

    provider.state.passwordWrite = 'refuse';
    const refused = await complete(await mailedSecret(emails.active)).expect(422);
    expect(refused.body.code).toBe('PASSWORD_NOT_CHANGED');
    expect(provider.signOuts).toEqual(['local', 'local']);

    await harness.admin`DELETE FROM private.demo_request_rate_limits`;
    const before = await gate(zeroSiteManager);
    const secret = await mailedSecret(emails.completed);
    provider.state.passwordWrite = 'timeout';
    const unknown = await complete(secret).expect(503);
    expect(unknown.body.code).toBe('OUTCOME_UNKNOWN');
    const after = await gate(zeroSiteManager);
    expect(after.invalid_before.getTime()).toBeGreaterThan(before.invalid_before.getTime());
  });

  it('allows the runtime role to change only a later cut-off on its own completed gate', async () => {
    const update = (
      actor: string,
      target: string,
      assignment: 'later' | 'earlier' | 'future' | 'other' | 'unchanged',
      marker: string = actor,
    ) =>
      runtime.begin(async (tx) => {
        await tx`SELECT set_config('gymtrack.auth_user_id', ${actor}, true),
          set_config('gymtrack.credential_recovery_self', ${marker}, true)`;
        const rows =
          assignment === 'later'
            ? await tx`UPDATE private.credential_gates SET invalid_before = now()
                WHERE auth_user_id = ${target} RETURNING auth_user_id`
            : assignment === 'earlier'
              ? await tx`UPDATE private.credential_gates
                  SET invalid_before = invalid_before - interval '1 millisecond'
                  WHERE auth_user_id = ${target} RETURNING auth_user_id`
              : assignment === 'future'
                ? await tx`UPDATE private.credential_gates
                    SET invalid_before = now() + interval '1 hour'
                    WHERE auth_user_id = ${target} RETURNING auth_user_id`
                : assignment === 'other'
                  ? await tx`UPDATE private.credential_gates
                      SET invalid_before = now(), updated_at = now()
                      WHERE auth_user_id = ${target} RETURNING auth_user_id`
                  : await tx`UPDATE private.credential_gates
                      SET invalid_before = invalid_before
                      WHERE auth_user_id = ${target} RETURNING auth_user_id`;
        return rows.length;
      });

    for (const assignment of ['earlier', 'future', 'other', 'unchanged'] as const) {
      expectDatabaseCode(
        await update(zeroSiteManager, zeroSiteManager, assignment).catch((error: unknown) => error),
        '42501',
      );
    }
    for (const marker of ['', atlasOwner]) {
      expectDatabaseCode(
        await update(zeroSiteManager, zeroSiteManager, 'later', marker).catch(
          (error: unknown) => error,
        ),
        '42501',
      );
    }
    expectDatabaseCode(
      await update(atlasManager, atlasManager, 'later').catch((error: unknown) => error),
      '42501',
    );
    expectDatabaseCode(
      await update(dualUser, dualUser, 'later').catch((error: unknown) => error),
      '42501',
    );
    expect(await update(atlasOwner, zeroSiteManager, 'later', zeroSiteManager)).toBe(0);
    expect(await update(zeroSiteManager, zeroSiteManager, 'later')).toBe(1);
  });
});
