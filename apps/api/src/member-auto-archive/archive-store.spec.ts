import { describe, expect, it, vi } from 'vitest';
import type { ArchiveBatchDecision } from './archive-decision.js';
import {
  parseArchiveApply,
  parseArchiveClaim,
  processArchiveBatchDetailed,
} from './archive-store.js';

const organizationId = '11111111-1111-4111-8111-111111111111';
const memberId = '22222222-2222-4222-8222-222222222222';
const revision = '33333333-3333-4333-8333-333333333333';

const member = {
  organizationId,
  memberId,
  revision,
  registeredOn: '2026-01-10',
  coverageEndsOn: '2026-01-10',
  returnedOn: null,
  keptOn: null,
  paidOn: null,
  archived: false,
  organizationStatus: 'active',
  notice: null,
};

const claim = {
  now: '2026-07-10T02:00:00.000Z',
  previousBatchAt: null,
  claimed: 1,
  deferred: 0,
  members: [member],
};

const applied = { noticed: 1, archived: 0, waiting: 0, requeued: 0 };

function fakeTransaction(responses: unknown[][]) {
  const calls: Array<{ query: string; values: unknown[] }> = [];
  const tx = (async (strings: TemplateStringsArray, ...values: unknown[]) => {
    calls.push({ query: strings.join(' '), values });
    const response = responses.shift();
    if (!response) throw new Error('Unexpected archive statement');
    return response;
  }) as unknown as Parameters<typeof processArchiveBatchDetailed>[0];
  return { tx, calls };
}

describe('automatic archive store parsing', () => {
  it('accepts the exact claim and apply shapes returned by PostgreSQL', () => {
    expect(parseArchiveClaim(claim, 25)).toMatchObject({
      claimed: 1,
      deferred: 0,
      previousBatchAt: null,
      members: [{ organizationId, memberId, revision, coverageEndsOn: '2026-01-10' }],
    });
    expect(parseArchiveApply(applied)).toEqual(applied);
  });

  it('rejects malformed claims and applies instead of coercing them', () => {
    for (const invalid of [
      null,
      { ...claim, extra: true },
      { ...claim, claimed: 0 },
      { ...claim, deferred: 2 },
      { ...claim, now: '2026-07-10T02:00:00Z' },
      { ...claim, members: [{ ...member, organizationStatus: 'deleted' }] },
      { ...claim, members: [{ ...member, registeredOn: '2026-02-30' }] },
      { ...claim, members: [{ ...member, archived: 'false' }] },
      { ...claim, members: [{ ...member, notice: { revision, deliveredAt: '2026-07-01' } }] },
      { ...claim, members: [{ ...member, extra: 1 }] },
    ]) {
      expect(() => parseArchiveClaim(invalid, 25)).toThrow();
    }
    for (const invalid of [
      null,
      { ...applied, extra: 1 },
      { noticed: -1, archived: 0, waiting: 0, requeued: 0 },
      { noticed: 1, archived: 0, waiting: 0 },
      { ...applied, archived: 26 },
    ]) {
      expect(() => parseArchiveApply(invalid)).toThrow();
    }
  });

  it('runs exactly claim then apply and returns the batch summary', async () => {
    const { tx, calls } = fakeTransaction([[{ claim }], [{ applied, delivered: 0 }]]);
    const decide = vi.fn((members: readonly unknown[]): ArchiveBatchDecision[] => {
      expect(members).toHaveLength(1);
      return [{
        organizationId, memberId, revision, action: 'notify', anchorOn: '2026-01-10',
        reason: 'coverage_ended', archiveOn: '2026-07-18', nextActionAt: new Date('2026-07-18T01:00:00.000Z'),
        keptOn: null, keepsNotice: false,
      }];
    });
    const result = await processArchiveBatchDetailed(tx, 25, decide);
    expect(result).toEqual({
      outcome: 'drained', claimed: 1, deferred: 0, noticed: 1, archived: 0, waiting: 0,
      requeued: 0, previousBatchAt: null,
    });
    expect(calls).toHaveLength(2);
    expect(calls[0]?.query).toContain('claim_member_auto_archive_batch');
    expect(calls[1]?.query).toContain('apply_member_auto_archive_batch');
    expect(calls[1]?.query).toContain('private.deliver_trial_alerts()');
    const payload = calls[1]?.values[0];
    expect(JSON.parse(String(payload))).toEqual([{
      organizationId, memberId, revision, action: 'notify', nextActionAt: '2026-07-18T01:00:00.000Z',
      keptOn: null, anchorOn: '2026-01-10', reason: 'coverage_ended', keepsNotice: false,
    }]);
  });

  it('continues draining trial reminders even when the archive queue is empty', async () => {
    const empty = { ...claim, claimed: 0, members: [] };
    const { tx } = fakeTransaction([[{ claim: empty }], [{ applied: { ...applied, noticed: 0 }, delivered: 100 }]]);
    await expect(processArchiveBatchDetailed(tx, 25, () => [])).resolves.toMatchObject({ outcome: 'more' });
  });

  it('rejects incomplete or unknown decisions before the apply statement', async () => {
    const decisions: unknown[] = [
      { action: 'notify', organizationId, memberId, revision, anchorOn: null, reason: 'coverage_ended', nextActionAt: null },
      { action: 'unknown', organizationId, memberId, revision },
      { action: 'wait', organizationId, memberId, revision, nextActionAt: null },
    ];
    for (const decision of decisions) {
      const { tx, calls } = fakeTransaction([[{ claim }], [{ applied, delivered: 0 }]]);
      await expect(processArchiveBatchDetailed(
        tx,
        25,
        () => [decision as ArchiveBatchDecision],
      )).rejects.toThrow();
      expect(calls).toHaveLength(1);
    }
    const { tx } = fakeTransaction([[{ claim }], [{ applied, delivered: 0 }]]);
    await expect(processArchiveBatchDetailed(tx, 25, () => [])).rejects.toThrow();
  });

  it('reports more when the claim filled the requested limit', async () => {
    const full = structuredClone(claim);
    full.claimed = 2;
    full.deferred = 1;
    const { tx } = fakeTransaction([[{ claim: full }], [{ applied, delivered: 0 }]]);
    const decide = (): ArchiveBatchDecision[] => [{
      organizationId, memberId, revision, action: 'wait', anchorOn: '2026-01-10',
      reason: 'coverage_ended', archiveOn: '2026-07-18', nextActionAt: new Date('2026-07-18T01:00:00.000Z'),
      keptOn: null, keepsNotice: true,
    }];
    await expect(processArchiveBatchDetailed(tx, 2, decide)).resolves.toMatchObject({
      outcome: 'more', claimed: 2, deferred: 1,
    });
  });
});
