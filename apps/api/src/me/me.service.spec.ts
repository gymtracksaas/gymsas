import type { DatabaseService } from '../database/database.service.js';
import type { PlatformAdminService } from '../platform-admin/platform-admin.service.js';
import { MeService } from './me.service.js';

function createService(
  execute: ReturnType<typeof vi.fn>,
  platformAdmin = false,
) {
  const databaseService = {
    withIdentity: vi.fn((_id, work) => work({ execute })),
  } as unknown as DatabaseService;
  const platformAdminService = {
    isEligible: vi.fn().mockResolvedValue(platformAdmin),
  } as unknown as PlatformAdminService;
  return new MeService(databaseService, platformAdminService);
}

describe('MeService', () => {
  it('returns an empty organization list for an identity with no memberships', async () => {
    const execute = vi.fn().mockResolvedValue([]);
    const service = createService(execute);

    await expect(service.getContext({ id: 'user-1' })).resolves.toEqual({
      user: { id: 'user-1' },
      organizations: [],
      platformAdmin: false,
    });
    expect(execute).toHaveBeenCalledTimes(1);
  });

  it('returns the live Platform Admin flag independently of staff memberships', async () => {
    const service = createService(vi.fn().mockResolvedValue([]), true);

    await expect(service.getContext({ id: 'platform-user' })).resolves.toEqual({
      user: { id: 'platform-user' },
      organizations: [],
      platformAdmin: true,
    });
  });

  it('gives owners all org sites and managers only assigned sites', async () => {
    const execute = vi
      .fn()
      // Active memberships for the user.
      .mockResolvedValueOnce([
        {
          membership_id: 'm-owner',
          organization_id: 'org-atlas',
          role: 'owner',
          organization_name: 'Atlas',
          organization_status: 'active',
        },
        {
          membership_id: 'm-manager',
          organization_id: 'org-rif',
          role: 'manager',
          organization_name: 'Rif',
          organization_status: 'active',
        },
      ])
      // Owner org sites.
      .mockResolvedValueOnce([
        { id: 'site-a1', name: 'Atlas One', timezone: 'Africa/Casablanca' },
        { id: 'site-a2', name: 'Atlas Two', timezone: 'Africa/Casablanca' },
      ])
      // Manager assigned sites.
      .mockResolvedValueOnce([
        { id: 'site-r1', name: 'Rif One', timezone: 'Africa/Casablanca' },
      ]);
    const service = createService(execute);

    await expect(
      service.getContext({ id: 'user-1', email: 'user@example.com' }),
    ).resolves.toEqual({
      user: { id: 'user-1', email: 'user@example.com' },
      organizations: [
        {
          id: 'org-atlas',
          name: 'Atlas',
          role: 'owner',
          status: 'active',
          sites: [
            {
              id: 'site-a1',
              name: 'Atlas One',
              timezone: 'Africa/Casablanca',
            },
            {
              id: 'site-a2',
              name: 'Atlas Two',
              timezone: 'Africa/Casablanca',
            },
          ],
        },
        {
          id: 'org-rif',
          name: 'Rif',
          role: 'manager',
          status: 'active',
          sites: [
            { id: 'site-r1', name: 'Rif One', timezone: 'Africa/Casablanca' },
          ],
        },
      ],
      platformAdmin: false,
    });
  });

  it('returns sites: [] for a manager with no assignments', async () => {
    const execute = vi
      .fn()
      .mockResolvedValueOnce([
        {
          membership_id: 'm-manager',
          organization_id: 'org-rif',
          role: 'manager',
          organization_name: 'Rif',
          organization_status: 'active',
        },
      ])
      .mockResolvedValueOnce([]);
    const service = createService(execute);

    await expect(service.getContext({ id: 'user-1' })).resolves.toEqual({
      user: { id: 'user-1' },
      organizations: [
        {
          id: 'org-rif',
          name: 'Rif',
          role: 'manager',
          status: 'active',
          sites: [],
        },
      ],
      platformAdmin: false,
    });
  });

  it('fails closed on unknown roles (grants no organization context)', async () => {
    const execute = vi.fn().mockResolvedValueOnce([
      {
        membership_id: 'm-x',
        organization_id: 'org-atlas',
        role: 'superadmin',
        organization_name: 'Atlas',
        organization_status: 'active',
      },
    ]);
    const service = createService(execute);

    const result = await service.getContext({ id: 'user-1' });

    expect(result.organizations).toEqual([]);
    expect(execute).toHaveBeenCalledTimes(1);
  });

  it('filters by the JWT identity only (no org/role from the caller)', async () => {
    const execute = vi.fn().mockResolvedValue([]);
    const service = createService(execute);

    await service.getContext({ id: 'jwt-user-id' });

    const membershipQuery = execute.mock.calls[0]?.[0] as {
      queryChunks?: unknown[];
    };
    const { text, params } = flattenSql(membershipQuery);
    expect(text).toContain('revoked_at IS NULL');
    expect(text).toContain('auth_user_id');
    expect(params).toContain('jwt-user-id');
  });

  it('returns provisioning owner context without operational sites', async () => {
    const execute = vi.fn().mockResolvedValueOnce([
      {
        membership_id: 'm-owner',
        organization_id: 'org-new',
        role: 'owner',
        organization_name: 'New Gym',
        organization_status: 'provisioning',
      },
    ]);
    const service = createService(execute);

    await expect(service.getContext({ id: 'owner-1' })).resolves.toMatchObject({
      organizations: [
        {
          id: 'org-new',
          name: 'New Gym',
          role: 'owner',
          status: 'provisioning',
          sites: [],
        },
      ],
    });
    expect(execute).toHaveBeenCalledTimes(1);
  });

  it('retains limited site read context for suspended owners', async () => {
    const execute = vi
      .fn()
      .mockResolvedValueOnce([
        {
          membership_id: 'm-owner',
          organization_id: 'org-paused',
          role: 'owner',
          organization_name: 'Paused Gym',
          organization_status: 'suspended',
        },
      ])
      .mockResolvedValueOnce([
        { id: 'site-old', name: 'Old Site', timezone: 'UTC' },
      ]);
    const service = createService(execute);

    await expect(service.getContext({ id: 'owner-1' })).resolves.toMatchObject({
      organizations: [
        {
          id: 'org-paused',
          name: 'Paused Gym',
          role: 'owner',
          status: 'suspended',
          sites: [{ id: 'site-old', name: 'Old Site', timezone: 'UTC' }],
        },
      ],
    });
    expect(execute).toHaveBeenCalledTimes(2);
  });

  it.each(['provisioning', 'suspended'] as const)(
    'returns no operational sites to %s managers',
    async (organization_status) => {
      const execute = vi.fn().mockResolvedValueOnce([
        {
          membership_id: 'm-manager',
          organization_id: 'org-paused',
          role: 'manager',
          organization_name: 'Paused Gym',
          organization_status,
        },
      ]);
      const service = createService(execute);

      await expect(
        service.getContext({ id: 'manager-1' }),
      ).resolves.toMatchObject({
        organizations: [
          {
            id: 'org-paused',
            role: 'manager',
            status: organization_status,
            sites: [],
          },
        ],
      });
      expect(execute).toHaveBeenCalledTimes(1);
    },
  );

  it('fails closed on an unknown organization status', async () => {
    const execute = vi.fn().mockResolvedValueOnce([
      {
        membership_id: 'm-owner',
        organization_id: 'org-atlas',
        role: 'owner',
        organization_name: 'Atlas',
        organization_status: 'unknown',
      },
    ]);
    const service = createService(execute);

    expect((await service.getContext({ id: 'owner-1' })).organizations).toEqual(
      [],
    );
    expect(execute).toHaveBeenCalledTimes(1);
  });
});

/** Flattens a drizzle SQL object's chunks into raw text + bound params. */
function flattenSql(query: { queryChunks?: unknown[] }): {
  text: string;
  params: unknown[];
} {
  const text: string[] = [];
  const params: unknown[] = [];
  const visit = (chunks: unknown[] | undefined) => {
    for (const chunk of chunks ?? []) {
      // Raw interpolated values stay as plain string chunks; drizzle binds
      // them as driver params (never inlines them into the SQL text).
      if (typeof chunk === 'string') {
        params.push(chunk);
        continue;
      }
      if (chunk !== null && typeof chunk === 'object') {
        const record = chunk as Record<string, unknown>;
        if (Array.isArray(record['queryChunks'])) {
          visit(record['queryChunks'] as unknown[]);
          continue;
        }
        const kind = (chunk as object).constructor?.name ?? '';
        if (kind === 'Param') {
          params.push(record['value']);
          continue;
        }
        // StringChunk stores its text as a string array.
        if (Array.isArray(record['value'])) {
          text.push((record['value'] as unknown[]).join(''));
        } else if (typeof record['value'] === 'string') {
          text.push(record['value'] as string);
        }
      }
    }
  };
  visit(query.queryChunks);
  return { text: text.join(''), params };
}
