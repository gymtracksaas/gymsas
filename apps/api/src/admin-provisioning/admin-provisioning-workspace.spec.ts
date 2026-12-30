import { allowAllCredentialGateFor } from '../../test/support/credential-gate-test-double.js';
import type { CredentialGateService } from '../auth/credential-gate.service.js';
import {
  ForbiddenException,
  NotFoundException,
  ServiceUnavailableException,
} from '@nestjs/common';
import type { DatabaseService } from '../database/database.service.js';
import type { PlatformAdminService } from '../platform-admin/platform-admin.service.js';
import type { AdminAuditService } from './admin-audit.service.js';
import { AdminProvisioningService } from './admin-provisioning.service.js';

const organizationRow = {
  id: '11111111-1111-4111-8111-111111111111',
  name: 'Atlas Gym',
  slug: 'atlas-gym',
  status: 'provisioning',
  phone: null,
  email: null,
  currency: 'MAD',
  timezone: 'Africa/Casablanca',
};
const siteRows = [
  { id: 'site-1', organizationId: '11111111-1111-4111-8111-111111111111', name: 'Casa', timezone: 'Africa/Casablanca' },
  { id: 'site-2', organizationId: '11111111-1111-4111-8111-111111111111', name: 'Rabat', timezone: 'Africa/Casablanca' },
];
const subscription = {
  current: {
    id: 'subscription-1', planName: 'Existing access', state: 'active', trial: false, memberLimit: null,
    startsAt: '2026-12-01T00:00:00.000Z', endsAt: null,
  },
  items: [],
  plans: [],
  payments: [],
  extensions: [],
  memberCount: 0,
  lastActivityAt: null,
};
const invitationExpiresAt = new Date('2027-01-01T00:00:00.000Z');
const invitationCreatedAt = new Date('2026-12-01T00:00:00.000Z');

function statementText(statement: unknown): string {
  const chunks = (statement as { queryChunks?: unknown }).queryChunks;
  return JSON.stringify(chunks ?? statement);
}

function organizationChain(rows: unknown[]) {
  return {
    from: vi.fn(() => ({
      where: vi.fn(async () => rows),
    })),
  };
}

function sitesChain(rows: unknown[]) {
  return {
    from: vi.fn(() => ({
      where: vi.fn(() => ({
        orderBy: vi.fn(async () => rows),
      })),
    })),
  };
}

function createService({
  eligible = true,
  readinessPolicy = true,
  organization = organizationRow,
  readiness = {
    activeOwnerCount: 1,
    invitationId: 'invitation-1',
    targetEmail: 'owner@example.test',
    targetRole: 'owner',
    expiresAt: invitationExpiresAt,
    createdAt: invitationCreatedAt,
  },
}: {
  eligible?: boolean;
  readinessPolicy?: boolean;
  organization?: typeof organizationRow | null;
  readiness?: Record<string, unknown> | undefined;
} = {}) {
  const org = organizationChain(organization ? [organization] : []);
  const sites = sitesChain(siteRows);
  let selectCalls = 0;
  const select = vi.fn(() => {
    selectCalls += 1;
    return selectCalls % 2 === 1 ? org : sites;
  });
  const execute = vi.fn(async (statement: unknown) => {
    const text = statementText(statement);
    if (text.includes('pg_catalog.pg_policies'))
      return readinessPolicy ? [{ policy: 1 }] : [];
    if (text.includes('set_config')) return [{ set_config: '' }];
    if (text.includes('staff_invitations')) return readiness ? [readiness] : [];
    if (text.includes('gym_subscriptions')) return [subscription];
    return [];
  });
  const tx = { select, execute };
  const withIdentity = vi.fn(
    (_id: string, work: (transaction: unknown) => unknown) => work(tx),
  );
  const database = { withIdentity } as unknown as DatabaseService;
  const isEligible = vi.fn().mockResolvedValue(eligible);
  const platformAdmins = { isEligible } as unknown as PlatformAdminService;
  return {
    service: new AdminProvisioningService(
      database,
      {} as AdminAuditService,
      platformAdmins,
      allowAllCredentialGateFor(database) as unknown as CredentialGateService,
    ),
    select,
    execute,
    isEligible,
    withIdentity,
  };
}

describe('AdminProvisioningService organization workspace round trips', () => {
  it('reuses the sites page for siteCount and reads readiness plus invitation once', async () => {
    const { service, execute } = createService();

    const result = await service.getOrganizationWorkspace({ id: 'platform-admin' }, '11111111-1111-4111-8111-111111111111');

    expect(result).toEqual({
      organization: organizationRow,
      subscription,
      sites: siteRows,
      readiness: {
        siteCount: 2,
        activeOwnerCount: 1,
        ready: true,
        missing: [],
      },
      invitations: [{
        id: 'invitation-1',
        targetEmail: 'owner@example.test',
        targetRole: 'owner',
        expiresAt: invitationExpiresAt,
        createdAt: invitationCreatedAt,
      }],
      suspension: null,
    });
    expect(execute).toHaveBeenCalledTimes(4);
    const statements = execute.mock.calls.map(([statement]) => statementText(statement));
    expect(statements[0]).toContain('pg_catalog.pg_policies');
    expect(statements[1]).toContain('set_config');
    expect(statements[2]).toContain('activeOwnerCount');
    expect(statements[2]).toContain('staff_invitations');
    expect(statements[2]).not.toContain('app.sites');
    expect(statements[2]).toContain('admin_gym_suspension');
    expect(statements[3]).toContain('gym_subscriptions');
  });

  it('verifies the workspace policy once per process, not on every request', async () => {
    const { service, execute } = createService();

    await service.getOrganizationWorkspace({ id: 'platform-admin' }, '11111111-1111-4111-8111-111111111111');
    await service.getOrganizationWorkspace({ id: 'platform-admin' }, '11111111-1111-4111-8111-111111111111');

    const statements = execute.mock.calls.map(([statement]) => statementText(statement));
    expect(
      statements.filter((statement) => statement.includes('pg_catalog.pg_policies')),
    ).toHaveLength(1);
    expect(execute).toHaveBeenCalledTimes(7);
  });

  it('returns no invitation when the pending owner invitation is absent', async () => {
    const { service } = createService({
      readiness: {
        activeOwnerCount: 0,
        invitationId: null,
        targetEmail: null,
        targetRole: null,
        expiresAt: null,
        createdAt: null,
      },
    });

    const result = await service.getOrganizationWorkspace({ id: 'platform-admin' }, '11111111-1111-4111-8111-111111111111');

    expect(result.invitations).toEqual([]);
    expect(result.readiness).toEqual({
      siteCount: 2,
      activeOwnerCount: 0,
      ready: false,
      missing: ['active_owner_required'],
    });
  });

  it('fails closed without the readiness configuration when the policy is absent', async () => {
    const { service, execute } = createService({ readinessPolicy: false });

    await expect(
      service.getOrganizationWorkspace({ id: 'platform-admin' }, '11111111-1111-4111-8111-111111111111'),
    ).rejects.toBeInstanceOf(ServiceUnavailableException);
    expect(execute).toHaveBeenCalledTimes(1);
  });

  it('fails closed without reading the workspace when ineligible', async () => {
    const { service, select, execute } = createService({ eligible: false });

    await expect(
      service.getOrganizationWorkspace({ id: 'owner-only' }, '11111111-1111-4111-8111-111111111111'),
    ).rejects.toBeInstanceOf(ForbiddenException);
    expect(select).not.toHaveBeenCalled();
    expect(execute).not.toHaveBeenCalled();
  });

  it('reports a missing organization before checking workspace readiness', async () => {
    const { service, execute } = createService({ organization: null });

    await expect(
      service.getOrganizationWorkspace({ id: 'platform-admin' }, '11111111-1111-4111-8111-111111111111'),
    ).rejects.toBeInstanceOf(NotFoundException);
    expect(execute).not.toHaveBeenCalled();
  });
});
