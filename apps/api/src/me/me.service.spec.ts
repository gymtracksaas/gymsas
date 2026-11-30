import type { DatabaseService } from '../database/database.service.js';
import { RbacRolloutState } from '../authorization/rbac-rollout.js';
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

  it('batches site reads across memberships and keeps their sites separate', async () => {
    const memberships = Array.from({ length: 10 }, (_, index) => ({
      membership_id: `membership-${index}`,
      organization_id: `org-${index}`,
      role: index % 2 === 0 ? 'owner' : 'manager',
      organization_name: `Gym ${index}`,
      organization_status: 'active',
    }));
    const execute = vi.fn()
      .mockResolvedValueOnce(memberships)
      .mockResolvedValueOnce([{ organization_id: 'org-0', id: 'owner-site', name: 'Owner site', timezone: 'UTC' }])
      .mockResolvedValueOnce([{ membership_id: 'membership-1', id: 'staff-site', name: 'Staff site', timezone: 'UTC' }])
      .mockResolvedValueOnce([]);

    const result = await createService(execute).getContext({ id: 'user-1' });

    expect(execute).toHaveBeenCalledTimes(4);
    expect(result.organizations[0]?.sites).toEqual([{ id: 'owner-site', name: 'Owner site', timezone: 'UTC' }]);
    expect(result.organizations[1]?.sites).toEqual([{ id: 'staff-site', name: 'Staff site', timezone: 'UTC' }]);
    expect(result.organizations[2]?.sites).toEqual([]);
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
        { organization_id: 'org-atlas', id: 'site-a1', name: 'Atlas One', timezone: 'Africa/Casablanca' },
        { organization_id: 'org-atlas', id: 'site-a2', name: 'Atlas Two', timezone: 'Africa/Casablanca' },
      ])
      // Manager assigned sites.
      .mockResolvedValueOnce([
        { membership_id: 'm-manager', id: 'site-r1', name: 'Rif One', timezone: 'Africa/Casablanca' },
      ])
      .mockResolvedValueOnce([]);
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
          cashPinRequired: false,
          hasCashPin: false,
        },
        {
          id: 'org-rif',
          name: 'Rif',
          role: 'manager',
          status: 'active',
          sites: [
            { id: 'site-r1', name: 'Rif One', timezone: 'Africa/Casablanca' },
          ],
          cashPinRequired: false,
          hasCashPin: false,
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
      .mockResolvedValueOnce([])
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
          cashPinRequired: false,
          hasCashPin: false,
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
    ])
      .mockResolvedValueOnce([]);
    const service = createService(execute);

    await expect(service.getContext({ id: 'owner-1' })).resolves.toMatchObject({
      organizations: [
        {
          id: 'org-new',
          name: 'New Gym',
          role: 'owner',
          status: 'provisioning',
          sites: [],
          cashPinRequired: false,
          hasCashPin: false,
        },
      ],
    });
    expect(execute).toHaveBeenCalledTimes(2);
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
        { organization_id: 'org-paused', id: 'site-old', name: 'Old Site', timezone: 'UTC' },
      ])
      .mockResolvedValueOnce([]);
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
    expect(execute).toHaveBeenCalledTimes(3);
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
      ])
      .mockResolvedValueOnce([]);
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
      expect(execute).toHaveBeenCalledTimes(2);
    },
  );

  it('reports the organization PIN toggle and the caller PIN state per organization', async () => {
    const execute = vi
      .fn()
      .mockResolvedValueOnce([
        {
          membership_id: 'm-owner',
          organization_id: 'org-atlas',
          role: 'owner',
          organization_name: 'Atlas',
          organization_status: 'active',
        },
      ])
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([
        { organization_id: 'org-atlas', cash_pin_required: true, has_cash_pin: true },
      ]);

    await expect(createService(execute).getContext({ id: 'owner-1' })).resolves.toMatchObject({
      organizations: [
        { id: 'org-atlas', cashPinRequired: true, hasCashPin: true },
      ],
    });
    const query = execute.mock.calls[2]?.[0] as { queryChunks?: unknown[] };
    const { text, params } = flattenSql(query);
    expect(text).toContain('organization_cash_settings');
    expect(text).toContain('staff_cash_pins');
    expect(params).toContain('owner-1');
  });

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

describe('MeService custom roles (GYM-81 additive context)', () => {
  const customMembership = {
    membership_id: 'm-custom',
    organization_id: 'org-atlas',
    role: null,
    custom_role_id: 'role-1',
    custom_role_name: 'Front desk',
    organization_name: 'Atlas',
    organization_status: 'active',
  };

  function createCustomService(rollout: RbacRolloutState) {
    const execute = vi
      .fn()
      .mockResolvedValueOnce([customMembership])
      .mockResolvedValueOnce([
        { membership_id: 'm-custom', id: 'site-a1', name: 'Atlas One', timezone: 'UTC' },
      ])
      .mockResolvedValueOnce([]);
    // Includes an Owner-locked key: it must never surface as a capability.
    const where = vi.fn().mockResolvedValue([
      { staffRoleId: 'role-1', key: 'members.read' },
      { staffRoleId: 'role-1', key: 'plans.update' },
    ]);
    const tx = {
      execute,
      select: vi.fn(() => ({ from: vi.fn(() => ({ where })) })),
    };
    const databaseService = {
      withIdentity: vi.fn((_id, work) => work(tx)),
    } as unknown as DatabaseService;
    const platformAdminService = {
      isEligible: vi.fn().mockResolvedValue(false),
    } as unknown as PlatformAdminService;
    return new MeService(databaseService, platformAdminService, rollout);
  }

  it('surfaces a custom role additively when enforcement is activated', async () => {
    const service = createCustomService(new RbacRolloutState(['members.read']));

    await expect(service.getContext({ id: 'user-1' })).resolves.toEqual({
      user: { id: 'user-1' },
      organizations: [
        {
          id: 'org-atlas',
          name: 'Atlas',
          role: 'custom',
          status: 'active',
          sites: [{ id: 'site-a1', name: 'Atlas One', timezone: 'UTC' }],
          cashPinRequired: false,
          hasCashPin: false,
          customRole: {
            id: 'role-1',
            name: 'Front desk',
            permissions: ['members.read'],
          },
        },
      ],
      platformAdmin: false,
    });
  });

  it('never reports a custom role as manager, and hides it while disabled', async () => {
    const service = createCustomService(RbacRolloutState.disabled());

    const result = await service.getContext({ id: 'user-1' });
    expect(result.organizations).toEqual([]);
  });

  it('exposes only rollout-activated actions, never stored-but-disabled keys', async () => {
    // The role stores read + create + update, but this deployment activates
    // only members.read: context must carry the effective set so the web
    // offers no control the API would deny.
    const execute = vi
      .fn()
      .mockResolvedValueOnce([customMembership])
      .mockResolvedValueOnce([
        { membership_id: 'm-custom', id: 'site-a1', name: 'Atlas One', timezone: 'UTC' },
      ])
      .mockResolvedValueOnce([]);
    const where = vi.fn().mockResolvedValue([
      { staffRoleId: 'role-1', key: 'members.read' },
      { staffRoleId: 'role-1', key: 'members.create' },
      { staffRoleId: 'role-1', key: 'members.update' },
    ]);
    const tx = {
      execute,
      select: vi.fn(() => ({ from: vi.fn(() => ({ where })) })),
    };
    const databaseService = {
      withIdentity: vi.fn((_id, work) => work(tx)),
    } as unknown as DatabaseService;
    const platformAdminService = {
      isEligible: vi.fn().mockResolvedValue(false),
    } as unknown as PlatformAdminService;
    const service = new MeService(
      databaseService,
      platformAdminService,
      new RbacRolloutState(['members.read']),
    );

    const result = await service.getContext({ id: 'user-1' });
    expect(result.organizations).toEqual([
      expect.objectContaining({
        role: 'custom',
        customRole: {
          id: 'role-1',
          name: 'Front desk',
          permissions: ['members.read'],
        },
      }),
    ]);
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
