import { BadRequestException, ConflictException } from '@nestjs/common';
import type { CredentialGateService } from '../auth/credential-gate.service.js';
import type { DatabaseService, DatabaseTransaction } from '../database/database.service.js';
import type { PlatformAdminService } from '../platform-admin/platform-admin.service.js';
import type { AdminAuditInput, AdminAuditService } from '../admin-provisioning/admin-audit.service.js';
import { AdminLifecycleService } from './admin-lifecycle.service.js';

const organizationId = '11111111-1111-4111-8111-111111111111';
const actor = { id: '22222222-2222-4222-8222-222222222222' };

type LifecycleSetup = {
  status?: 'active' | 'suspended' | 'provisioning';
  eligible?: boolean;
};

function createService({
  status = 'active',
  eligible = true,
}: LifecycleSetup = {}) {
  const execute = vi.fn(async (statement: unknown) => {
    const text = JSON.stringify((statement as { queryChunks?: unknown }).queryChunks ?? statement);
    if (text.includes('staff_memberships')) return [{ siteCount: 1, activeOwnerCount: 1 }];
    if (text.includes('set_config')) return [{ set_config: '' }];
    return [];
  });
  const organization = {
    id: organizationId,
    status,
  };
  const select = vi.fn(() => ({
    from: vi.fn(() => ({
      where: vi.fn(() => ({
        for: vi.fn(async () => [organization]),
      })),
    })),
  }));
  const update = vi.fn(() => ({
    set: vi.fn(() => ({
      where: vi.fn(() => ({
        returning: vi.fn(async () => [{ ...organization, status: status === 'active' ? 'suspended' : 'active' }]),
      })),
    })),
  }));
  const tx = { select, update, execute };
  const record = vi.fn(async (_tx: DatabaseTransaction, _event: AdminAuditInput) => undefined);
  const audit = { record } as unknown as AdminAuditService;
  const isEligible = vi.fn().mockResolvedValue(eligible);
  const platformAdmins = { isEligible } as unknown as PlatformAdminService;
  const credentialGate = {
    withAllowedIdentityWrite: vi.fn(
      (_user: unknown, work: (transaction: DatabaseTransaction) => Promise<unknown>) =>
        work(tx as unknown as DatabaseTransaction),
    ),
    withAllowedIdentityRead: vi.fn(
      (_user: unknown, work: (transaction: DatabaseTransaction) => Promise<unknown>) =>
        work(tx as unknown as DatabaseTransaction),
    ),
  } as unknown as CredentialGateService;
  const database = { withIdentity: vi.fn() } as unknown as DatabaseService;
  return {
    service: new AdminLifecycleService(database, audit, platformAdmins, credentialGate),
    update,
    record,
    execute,
    isEligible,
    organization,
  };
}

describe('AdminLifecycleService input validation', () => {
  it.each([
    undefined,
    null,
    {},
    { reason: '' },
    { reason: '   ' },
    { reason: 'x'.repeat(501) },
    { reason: 'Valid', extra: true },
    { reason: 42 },
    { reason: 'Impay\u0000 depuis' },
    { reason: 'Impay\uD800 depuis' },
    ['Valid'],
    'Valid',
  ])('refuses suspension input %j before locking or writing', async (input) => {
    const { service, update, record, organization } = createService();
    await expect(
      service.suspend({ id: actor.id }, organizationId, input),
    ).rejects.toBeInstanceOf(BadRequestException);
    expect(update).not.toHaveBeenCalled();
    expect(record).not.toHaveBeenCalled();
    expect(organization.status).toBe('active');
  });

  it('stores the trimmed reason in the suspension audit metadata', async () => {
    const { service, record, organization } = createService({ status: 'active' });
    await service.suspend({ id: actor.id }, organizationId, {
      reason: '  Impayé depuis novembre  ',
    });
    expect(record).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({
      eventType: 'organization.suspended',
      metadata: {
        previousStatus: 'active',
        status: 'suspended',
        reason: 'Impayé depuis novembre',
      },
    }));
  });

  it('checks platform-admin eligibility before validating the suspension body', async () => {
    const { service, isEligible, record } = createService({ eligible: false });
    await expect(
      service.suspend({ id: actor.id }, organizationId, {}),
    ).rejects.toMatchObject({ status: 403 });
    expect(isEligible).toHaveBeenCalled();
    expect(record).not.toHaveBeenCalled();
  });

  it('accepts activation without a body, with an empty object, and with a note', async () => {
    for (const [input, expectedNote] of [
      [undefined, undefined],
      [{}, undefined],
      [{ note: '   ' }, undefined],
      [{ note: '  Retour après paiement  ' }, 'Retour après paiement'],
    ] as const) {
      const { service, record } = createService({ status: 'suspended' });
      await service.activate({ id: actor.id }, organizationId, input);
      const metadata = record.mock.calls[0]?.[1]?.metadata;
      expect(metadata).toEqual({
        previousStatus: 'suspended',
        status: 'active',
        ...(expectedNote === undefined ? {} : { note: expectedNote }),
      });
    }
  });

  it.each([
    null,
    [],
    'note',
    { note: 42 },
    { note: null },
    { note: 'x'.repeat(501) },
    { note: 'Valid', extra: true },
    { note: 'Retour\u0000' },
    { note: 'Retour\uDC00' },
  ])('refuses invalid activation input %j before writing', async (input) => {
    const { service, update, record } = createService({ status: 'suspended' });
    await expect(
      service.activate({ id: actor.id }, organizationId, input),
    ).rejects.toBeInstanceOf(BadRequestException);
    expect(update).not.toHaveBeenCalled();
    expect(record).not.toHaveBeenCalled();
  });

  it('refuses suspending an organization that is not active after locking', async () => {
    const { service, record } = createService({ status: 'suspended' });
    await expect(
      service.suspend({ id: actor.id }, organizationId, { reason: 'Impayé' }),
    ).rejects.toBeInstanceOf(ConflictException);
    expect(record).not.toHaveBeenCalled();
  });
});
