import { HttpException } from '@nestjs/common';
import { describe, expect, it, vi } from 'vitest';

import type { AuthenticatedUser } from '../auth/auth-user.js';
import {
  CredentialGateReadException,
  CredentialGateService,
} from '../auth/credential-gate.service.js';
import { RbacRolloutState } from '../authorization/rbac-rollout.js';
import {
  financialHarness,
  type FinancialFixture,
} from '../payments/financial-test-support.js';
import { allowAllCredentialGateFor } from '../../test/support/credential-gate-test-double.js';
import type { DeadlineFilters } from './deadline-views.js';
import { MembershipDeadlinesService } from './membership-deadlines.service.js';

const organizationId = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const authUserId = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
const siteId = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd';
const user: AuthenticatedUser = { id: authUserId };
const filters: DeadlineFilters = { view: 'today' };

function fixture(role: 'owner' | 'manager'): FinancialFixture {
  return {
    membership: {
      id: 'membership-1',
      authUserId,
      organizationId,
      role,
      customRoleId: null,
    },
    organizationId,
    organizationStatus: 'active',
    grantedPermissionKeys: [],
    siteIds: role === 'owner' ? [] : [siteId],
    periods: [],
    payments: [],
    agreement: null,
    memberStatus: null,
    previousCommand: null,
    insertedPeriod: null,
    failInsertTable: null,
  };
}

function exportService(role: 'owner' | 'manager') {
  const harness = financialHarness(fixture(role));
  const service = new MembershipDeadlinesService(
    harness.database,
    RbacRolloutState.disabled(),
    allowAllCredentialGateFor(harness.database) as unknown as CredentialGateService,
  );
  return { harness, service };
}

describe('deadline export credential transaction', () => {
  it('evaluates the credential gate before parsing the export request', async () => {
    const harness = financialHarness(fixture('owner'));
    const gate = {
      withAllowedIdentityRead: async (): Promise<never> => {
        throw new CredentialGateReadException({
          statusCode: 403,
          code: 'PASSWORD_CHANGE_REQUIRED',
          message: 'A password change is required',
        }, 403);
      },
    } as unknown as CredentialGateService;
    const service = new MembershipDeadlinesService(
      harness.database,
      RbacRolloutState.disabled(),
      gate,
    );
    const parse = vi.fn(() => ({ organizationId, filters }));

    const error: unknown = await service.exportForRequest(user, parse).catch((caught: unknown) => caught);

    expect(parse).not.toHaveBeenCalled();
    expect(error).toBeInstanceOf(HttpException);
    expect((error as HttpException).getStatus()).toBe(403);
    expect((error as HttpException).getResponse()).toMatchObject({
      code: 'PASSWORD_CHANGE_REQUIRED',
    });
    expect(harness.statements).toEqual([]);
  });

  it('fetches bounded cursor batches on the gate transaction', async () => {
    const { harness, service } = exportService('owner');
    const withIdentity = vi.spyOn(harness.database, 'withIdentity');
    const parse = vi.fn(() => ({ organizationId, filters }));

    const chunks = await service.exportForRequest(user, parse);
    expect(Buffer.concat(chunks).toString()).toContain('Nom complet');

    expect(parse).toHaveBeenCalledTimes(1);
    expect(withIdentity).toHaveBeenCalledTimes(1);
    expect(harness.statements).toEqual([
      expect.stringContaining('DECLARE deadline_export NO SCROLL CURSOR'),
      'FETCH FORWARD 2000 FROM deadline_export',
    ]);
  });

  it('denies a Manager before opening the export cursor', async () => {
    const { harness, service } = exportService('manager');

    await expect(
      service.exportForRequest(user, () => ({ organizationId, filters })),
    ).rejects.toMatchObject({ status: 403 });

    expect(harness.statements).toEqual([]);
    expect(harness.selects).not.toContain('memberships');
  });
});
