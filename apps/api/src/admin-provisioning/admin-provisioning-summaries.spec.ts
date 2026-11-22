import { BadRequestException } from '@nestjs/common';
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

function createService(rows: unknown[]) {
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

  const invitationQuery = {
    from: vi.fn(),
    where: vi.fn(),
    orderBy: vi.fn().mockResolvedValue([]),
  };
  invitationQuery.from.mockReturnValue(invitationQuery);
  invitationQuery.where.mockReturnValue(invitationQuery);

  const execute = vi
    .fn()
    .mockResolvedValueOnce([{ policy: 1 }])
    .mockResolvedValueOnce([])
    .mockResolvedValueOnce([])
    .mockResolvedValueOnce([]);
  const tx = {
    select: vi.fn(() => chain),
    selectDistinctOn: vi.fn(() => invitationQuery),
    execute,
  };
  const withIdentity = vi.fn(
    (_id: string, work: (transaction: unknown) => unknown) => work(tx),
  );
  const database = { withIdentity } as unknown as DatabaseService;
  const platformAdmins = {
    isEligible: vi.fn().mockResolvedValue(true),
  } as unknown as PlatformAdminService;
  return {
    service: new AdminProvisioningService(
      database,
      {} as AdminAuditService,
      platformAdmins,
    ),
    chain,
    withIdentity,
  };
}

describe('AdminProvisioningService organization summary pagination', () => {
  it('reports no further pages on the final allowed page even with a lookahead row', async () => {
    const { service, chain } = createService(pageRows);

    const result = await service.listOrganizationSummaries('platform-admin', {
      page: '5001',
    });

    expect(result.page).toBe(5001);
    expect(result.items).toHaveLength(20);
    expect(result.hasMore).toBe(false);
    expect(chain.limit).toHaveBeenCalledWith(21);
    expect(chain.offset).toHaveBeenCalledWith(100000);
  });

  it('reports another page on page 5000 when a lookahead row exists', async () => {
    const { service, chain } = createService(pageRows);

    const result = await service.listOrganizationSummaries('platform-admin', {
      page: '5000',
    });

    expect(result.page).toBe(5000);
    expect(result.items).toHaveLength(20);
    expect(result.hasMore).toBe(true);
    expect(chain.offset).toHaveBeenCalledWith(99980);
  });

  it('rejects page 5002 without querying organizations', async () => {
    const { service, withIdentity } = createService(pageRows);

    await expect(
      service.listOrganizationSummaries('platform-admin', { page: '5002' }),
    ).rejects.toBeInstanceOf(BadRequestException);
    expect(withIdentity).not.toHaveBeenCalled();
  });
});
