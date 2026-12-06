import { describe, expect, it } from 'vitest';

import { parseProvisioningOperationReturningRow } from './provisioning-operation-row.js';

const claimedRow = {
  id: '11111111-2222-4333-8444-555555555555',
  applicationId: '22222222-3333-4444-8555-666666666666',
  claimedDecisionVersion: 0,
  organizationId: '33333333-4444-4555-8666-777777777777',
  reservedPrincipalId: '44444444-5555-4666-8777-888888888888',
  authUserId: null,
  membershipId: null,
  status: 'claimed',
  stage: 'claimed',
  attempt: 0,
  fence: 0,
  leaseExpiresAt: null,
  heldAt: null,
  failureCode: null,
  credentialIntentStatus: 'not_started',
  credentialIntentGeneration: 1,
  credentialIntentAt: null,
  createdAt: '2026-12-05 12:56:00.682093+00',
  updatedAt: '2026-12-05 12:56:00.682093+00',
};

describe('parseProvisioningOperationReturningRow', () => {
  it('converts PostgreSQL timestamp strings to Dates and preserves the exact contract', () => {
    const parsed = parseProvisioningOperationReturningRow([claimedRow]);

    expect(parsed).toMatchObject({
      id: claimedRow.id,
      applicationId: claimedRow.applicationId,
      claimedDecisionVersion: 0,
      organizationId: claimedRow.organizationId,
      reservedPrincipalId: claimedRow.reservedPrincipalId,
      authUserId: null,
      membershipId: null,
      status: 'claimed',
      stage: 'claimed',
      attempt: 0,
      fence: 0,
      leaseExpiresAt: null,
      heldAt: null,
      failureCode: null,
      credentialIntentStatus: 'not_started',
      credentialIntentGeneration: 1,
      credentialIntentAt: null,
    });
    expect(parsed.createdAt).toBeInstanceOf(Date);
    expect(parsed.createdAt.toISOString()).toBe('2026-12-05T12:56:00.682Z');
    expect(parsed.updatedAt).toBeInstanceOf(Date);

    const withDates = parseProvisioningOperationReturningRow([
      {
        ...claimedRow,
        authUserId: '44444444-5555-4666-8777-888888888888',
        membershipId: '55555555-6666-4777-8888-999999999999',
        leaseExpiresAt: new Date('2026-12-05T12:57:00.000Z'),
        credentialIntentAt: new Date('2026-12-05T12:56:01.000Z'),
        createdAt: new Date('2026-12-05T12:56:00.682Z'),
        updatedAt: new Date('2026-12-05T12:56:00.682Z'),
      },
    ]);
    expect(withDates.leaseExpiresAt).toBeInstanceOf(Date);
    expect(withDates.credentialIntentAt).toBeInstanceOf(Date);
    expect(withDates.authUserId).toBe('44444444-5555-4666-8777-888888888888');
  });

  it('rejects missing, extra, or wrong-typed columns without leaking row values', () => {
    const missing = { ...claimedRow } as Record<string, unknown>;
    delete missing.fence;
    const malformed: Array<unknown> = [
      [],
      [claimedRow, claimedRow],
      'not-a-row-list',
      [null],
      [{ ...claimedRow, extraCanaryColumn: 'canary-value' }],
      [missing],
      [{ ...claimedRow, attempt: 'canary-value' }],
      [{ ...claimedRow, fence: 0.5 }],
      [{ ...claimedRow, attempt: -1 }],
      [{ ...claimedRow, id: 'not-a-uuid' }],
      [{ ...claimedRow, authUserId: 42 }],
      [{ ...claimedRow, status: '' }],
      [{ ...claimedRow, failureCode: 42 }],
      [{ ...claimedRow, createdAt: 'canary-value' }],
      [{ ...claimedRow, leaseExpiresAt: 'canary-value' }],
      [{ ...claimedRow, credentialIntentGeneration: true }],
    ];

    for (const rows of malformed) {
      let message = '';
      try {
        parseProvisioningOperationReturningRow(rows as never);
      } catch (error) {
        message = error instanceof Error ? error.message : '';
      }
      expect(message).toBe(
        'Provisioning operation reservation returned an unexpected row',
      );
      expect(message).not.toContain('canary');
    }
  });
});
