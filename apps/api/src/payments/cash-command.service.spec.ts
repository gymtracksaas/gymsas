import { ConfigService } from '@nestjs/config';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { CashCommandService } from './cash-command.service.js';
import { financialHarness } from './financial-test-support.js';

const organizationId = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const user = { id: 'cccccccc-cccc-4ccc-8ccc-cccccccccccc', email: 'owner@example.test' };
const input = { pin: '483917', password: 'test-password' };

function setup() {
  const harness = financialHarness({
    membership: { id: 'owner', authUserId: user.id, organizationId, role: 'owner', customRoleId: null },
    organizationId,
    organizationStatus: 'active',
    grantedPermissionKeys: [],
    siteIds: [],
    periods: [],
    payments: [],
    agreement: null,
    memberStatus: null,
    previousCommand: null,
    insertedPeriod: null,
    failInsertTable: null,
  });
  const config = new ConfigService({
    SUPABASE_URL: 'https://auth.example.test',
    SUPABASE_PUBLISHABLE_KEY: 'test-key',
  });
  const provider = vi.fn<typeof fetch>();
  vi.stubGlobal('fetch', provider);
  return {
    configure: () => new CashCommandService(harness.database, config).configure(user, organizationId, input),
    writes: harness.writes,
    provider,
  };
}

afterEach(() => vi.unstubAllGlobals());

describe('cash code reauthentication', () => {
  it('writes a verifier after the provider confirms the same user', async () => {
    const { configure, provider, writes } = setup();
    provider.mockResolvedValue(Response.json({ user: { id: user.id } }));

    await expect(configure()).resolves.toEqual({ configured: true });
    expect(writes).toHaveLength(1);
    expect(writes[0]?.sql).toContain('INSERT INTO private.owner_cash_codes');
  });

  it.each([
    ['null response', null],
    ['primitive response', 'unexpected'],
    ['array response', []],
    ['empty response', {}],
    ['missing user', { access_token: 'synthetic' }],
    ['null user', { user: null }],
    ['primitive user', { user: 'unexpected' }],
    ['array user', { user: [] }],
    ['missing ID', { user: {} }],
    ['non-string ID', { user: { id: 123 } }],
    ['different ID', { user: { id: 'another-user' } }],
  ])('rejects a %s without writing a verifier', async (_label, payload) => {
    const { configure, provider, writes } = setup();
    provider.mockResolvedValue(Response.json(payload));

    await expect(configure()).rejects.toMatchObject({ response: { code: 'REAUTH_REQUIRED' } });
    expect(writes).toEqual([]);
  });

  it('leaves the configured verifier in place after a malformed response', async () => {
    const { configure, provider, writes } = setup();
    provider
      .mockResolvedValueOnce(Response.json({ user: { id: user.id } }))
      .mockResolvedValueOnce(new Response('{'));

    await configure();
    const configuredWrites = [...writes];
    await expect(configure()).rejects.toMatchObject({ response: { code: 'SERVICE_UNAVAILABLE' } });
    expect(configuredWrites).toHaveLength(1);
    expect(writes).toEqual(configuredWrites);
  });

  it.each([
    [400, 'REAUTH_REQUIRED'],
    [401, 'REAUTH_REQUIRED'],
    [403, 'REAUTH_REQUIRED'],
    [429, 'SERVICE_UNAVAILABLE'],
    [500, 'SERVICE_UNAVAILABLE'],
  ])('maps a provider HTTP %i without writing a verifier', async (status, code) => {
    const { configure, provider, writes } = setup();
    provider.mockResolvedValue(new Response(null, { status }));

    await expect(configure()).rejects.toMatchObject({ response: { code } });
    expect(writes).toEqual([]);
  });

  it.each([
    ['invalid JSON', () => Promise.resolve(new Response('{'))],
    ['network rejection', () => Promise.reject(new TypeError('network failure'))],
    ['timeout', () => Promise.reject(new DOMException('timed out', 'TimeoutError'))],
    ['unreadable body', () => Promise.resolve(new Response(new ReadableStream({
      start(controller) { controller.error(new Error('body read failed')); },
    })))],
  ] as const)('maps %s to service unavailable without writing a verifier', async (_label, response) => {
    const { configure, provider, writes } = setup();
    provider.mockImplementation(response);

    await expect(configure()).rejects.toMatchObject({ response: { code: 'SERVICE_UNAVAILABLE' } });
    expect(writes).toEqual([]);
  });
});
