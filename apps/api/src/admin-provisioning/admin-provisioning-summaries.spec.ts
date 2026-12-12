import {
  BadRequestException,
  ForbiddenException,
  ServiceUnavailableException,
} from '@nestjs/common';
import type { DatabaseService } from '../database/database.service.js';
import type { PlatformAdminService } from '../platform-admin/platform-admin.service.js';
import type { AdminAuditService } from './admin-audit.service.js';
import { AdminProvisioningService } from './admin-provisioning.service.js';

const pageRows = Array.from({ length: 21 }, (_, index) => ({
  id: `org-${index}`,
  name: `Gym ${String(index).padStart(2, '0')}`,
  slug: `gym-${index}`,
  status: 'active',
  phone: null,
  email: null,
  currency: 'MAD',
  timezone: 'Africa/Casablanca',
}));

function directoryRow(organizationId: string) {
  return {
    organizationId,
    siteCount: 1,
    activeOwnerCount: 1,
    invitationId: null,
    targetEmail: null,
    targetRole: null,
    expiresAt: null,
    createdAt: null,
  };
}

function statementText(statement: unknown): string {
  const chunks = (statement as { queryChunks?: unknown }).queryChunks;
  return JSON.stringify(chunks ?? statement);
}

function createService({
  rows = pageRows,
  eligible = true,
  readinessPolicy = true,
  directoryRows = pageRows.slice(0, 20).map((row) => directoryRow(row.id)),
}: {
  rows?: (typeof pageRows)[number][];
  eligible?: boolean;
  readinessPolicy?: boolean;
  directoryRows?: ReturnType<typeof directoryRow>[];
} = {}) {
  const chain = {
    from: vi.fn(),
    where: vi.fn(),
    orderBy: vi.fn(),
    limit: vi.fn(),
    offset: vi.fn().mockResolvedValue(rows),
  };
  chain.from.mockReturnValue(chain);
  chain.where.mockReturnValue(chain);
  chain.orderBy.mockReturnValue(chain);
  chain.limit.mockReturnValue(chain);

  const execute = vi.fn(async (statement: unknown) => {
    const text = statementText(statement);
    if (text.includes('credential_gate_allows_business_access')) return [{ allowed: true, organizationStatus: null }];
    if (text.includes('pg_catalog.pg_policies'))
      return readinessPolicy ? [{ policy: 1 }] : [];
    if (text.includes('latest_invitation')) return directoryRows;
    return [];
  });
  const tx = {
    select: vi.fn(() => chain),
    execute,
  };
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
    ),
    chain,
    execute,
    isEligible,
    withIdentity,
  };
}

describe('AdminProvisioningService organization summary pagination', () => {
  it('serves the first bounded summary page when a caller omits page', async () => {
    const { service, chain } = createService();

    const result = await service.listOrganizationSummaries({ id: 'platform-admin' }, {});

    expect(result).toMatchObject({ page: 1, hasMore: true });
    expect(result.items.map(({ organization }) => organization.id)).toEqual(
      pageRows.slice(0, 20).map(({ id }) => id),
    );
    expect(chain.limit).toHaveBeenCalledWith(21);
    expect(chain.offset).toHaveBeenCalledWith(0);
  });

  it('reports no further pages on the final allowed page even with a lookahead row', async () => {
    const { service, chain } = createService();

    const result = await service.listOrganizationSummaries({ id: 'platform-admin' }, {
      page: '5001',
    });

    expect(result.page).toBe(5001);
    expect(result.items).toHaveLength(20);
    expect(result.hasMore).toBe(false);
    expect(chain.limit).toHaveBeenCalledWith(21);
    expect(chain.offset).toHaveBeenCalledWith(100000);
  });

  it('reports another page on page 5000 when a lookahead row exists', async () => {
    const { service, chain } = createService();

    const result = await service.listOrganizationSummaries({ id: 'platform-admin' }, {
      page: '5000',
    });

    expect(result.page).toBe(5000);
    expect(result.items).toHaveLength(20);
    expect(result.hasMore).toBe(true);
    expect(chain.offset).toHaveBeenCalledWith(99980);
  });

  it('rejects page 5002 after authorizing without querying organizations', async () => {
    const { service, chain, isEligible, withIdentity } = createService();

    await expect(
      service.listOrganizationSummaries({ id: 'platform-admin' }, { page: '5002' }),
    ).rejects.toBeInstanceOf(BadRequestException);
    expect(withIdentity).toHaveBeenCalledTimes(1);
    expect(isEligible).toHaveBeenCalledTimes(1);
    expect(chain.offset).not.toHaveBeenCalled();
  });
});

describe('AdminProvisioningService organization summary round trips', () => {
  it('reads eligibility, the page, readiness config and consolidated counts once each', async () => {
    const { service, execute, isEligible } = createService();

    const result = await service.listOrganizationSummaries({ id: 'platform-admin' }, {
      page: '1',
    });

    expect(isEligible).toHaveBeenCalledTimes(1);
    expect(execute).toHaveBeenCalledTimes(4);
    const [, ...statements] = execute.mock.calls.map(([statement]) => statementText(statement));
    expect(statements[0]).toContain('pg_catalog.pg_policies');
    expect(statements[1]).toContain('set_config');
    expect(statements[2]).toContain('latest_invitation');
    expect(statements[2]).toContain('activeOwnerCount');
    expect(result.items[0].readiness).toEqual({
      siteCount: 1,
      activeOwnerCount: 1,
      ready: true,
      missing: [],
    });
  });

  it('verifies the directory policy once per process, not on every request', async () => {
    const { service, execute } = createService();

    await service.listOrganizationSummaries({ id: 'platform-admin' }, { page: '1' });
    await service.listOrganizationSummaries({ id: 'platform-admin' }, { page: '1' });

    const statements = execute.mock.calls.map(([statement]) => statementText(statement));
    expect(
      statements.filter((statement) => statement.includes('pg_catalog.pg_policies')),
    ).toHaveLength(1);
  });

  it('fails closed without reading counts when the readiness policy is absent', async () => {
    const { service, execute, chain } = createService({
      readinessPolicy: false,
    });

    await expect(
      service.listOrganizationSummaries({ id: 'platform-admin' }, { page: '1' }),
    ).rejects.toBeInstanceOf(ServiceUnavailableException);
    expect(chain.offset).toHaveBeenCalledTimes(1);
    expect(execute).toHaveBeenCalledTimes(2);
  });

  it('fails closed without reading summaries when the identity is not an active Platform Admin', async () => {
    const { service, chain } = createService({ eligible: false });

    await expect(
      service.listOrganizationSummaries({ id: 'owner-only' }, { page: '1' }),
    ).rejects.toBeInstanceOf(ForbiddenException);
    expect(chain.offset).not.toHaveBeenCalled();
  });
});
