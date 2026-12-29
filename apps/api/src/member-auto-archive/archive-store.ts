import type postgres from 'postgres';
import { UUID_PATTERN } from '../customer-domain/validation/scalars.js';
import {
  isArchiveAction,
  isArchiveReason,
  type ArchiveAction,
  type ArchiveBatchDecision,
  type ArchiveReason,
  type ArchiveWorkItem,
} from './archive-decision.js';

type ClaimRecord = {
  now: Date;
  previousBatchAt: Date | null;
  claimed: number;
  deferred: number;
  members: ArchiveWorkItem[];
};

type AppliedRecord = {
  noticed: number;
  archived: number;
  waiting: number;
  requeued: number;
};

export type ArchiveBatchSummary = AppliedRecord & {
  outcome: 'drained' | 'more';
  claimed: number;
  deferred: number;
  previousBatchAt: Date | null;
};

const isoInstant = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?(?:Z|[+-]\d{2}:\d{2})$/;
const statuses = ['active', 'suspended', 'provisioning'] as const;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isUnknownArray(value: unknown): value is readonly unknown[] {
  return Array.isArray(value);
}

function object(value: unknown, label: string): Record<string, unknown> {
  if (!isRecord(value)) throw new Error(`Invalid ${label}`);
  return value;
}

function keys(value: Record<string, unknown>, expected: readonly string[], label: string) {
  const actual = Object.keys(value).sort();
  const wanted = [...expected].sort();
  if (actual.length !== wanted.length || actual.some((key, index) => key !== wanted[index])) {
    throw new Error(`Invalid ${label} keys`);
  }
}

function integer(value: unknown, minimum: number, maximum: number, label: string) {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < minimum || value > maximum) {
    throw new Error(`Invalid ${label}`);
  }
  return value;
}

function uuid(value: unknown, label: string) {
  if (typeof value !== 'string' || !UUID_PATTERN.test(value)) throw new Error(`Invalid ${label}`);
  return value.toLowerCase();
}

function calendarDate(value: unknown, label: string) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value) || value.startsWith('0000')) {
    throw new Error(`Invalid ${label}`);
  }
  const parsed = new Date(`${value}T00:00:00.000Z`);
  if (!Number.isFinite(parsed.getTime()) || parsed.toISOString().slice(0, 10) !== value) {
    throw new Error(`Invalid ${label}`);
  }
  return value;
}

function optionalDate(value: unknown, label: string) {
  return value === null ? null : calendarDate(value, label);
}

function instant(value: unknown, label: string) {
  if (typeof value !== 'string' || !isoInstant.test(value)) throw new Error(`Invalid ${label}`);
  const parsed = new Date(value);
  if (!Number.isFinite(parsed.getTime())) throw new Error(`Invalid ${label}`);
  return parsed;
}

function optionalInstant(value: unknown, label: string) {
  return value === null ? null : instant(value, label);
}

function status(value: unknown) {
  const found = statuses.find((entry) => entry === value);
  if (!found) throw new Error('Invalid organization status');
  return found;
}

function parseMember(value: unknown): ArchiveWorkItem {
  const member = object(value, 'archive member');
  keys(member, [
    'organizationId', 'memberId', 'revision', 'registeredOn', 'coverageEndsOn', 'returnedOn',
    'keptOn', 'paidOn', 'archived', 'organizationStatus', 'notice',
  ], 'archive member');
  const archived = member.archived;
  if (typeof archived !== 'boolean') throw new Error('Invalid archived flag');
  let notice: ArchiveWorkItem['notice'] = null;
  if (member.notice !== null) {
    const noticeValue = object(member.notice, 'archive notice');
    keys(noticeValue, ['revision', 'deliveredAt'], 'archive notice');
    notice = {
      revision: uuid(noticeValue.revision, 'notice revision'),
      deliveredAt: instant(noticeValue.deliveredAt, 'notice delivery'),
    };
  }
  return {
    organizationId: uuid(member.organizationId, 'organization id'),
    memberId: uuid(member.memberId, 'member id'),
    revision: uuid(member.revision, 'member revision'),
    registeredOn: calendarDate(member.registeredOn, 'registration date'),
    coverageEndsOn: optionalDate(member.coverageEndsOn, 'coverage end'),
    returnedOn: optionalDate(member.returnedOn, 'return date'),
    keptOn: optionalDate(member.keptOn, 'kept date'),
    paidOn: optionalDate(member.paidOn, 'payment date'),
    archived,
    organizationStatus: status(member.organizationStatus),
    notice,
  };
}

export function parseArchiveClaim(value: unknown, limit: number): ClaimRecord {
  integer(limit, 1, 25, 'limit');
  const claim = object(value, 'archive claim');
  keys(claim, ['now', 'previousBatchAt', 'claimed', 'deferred', 'members'], 'archive claim');
  const claimed = integer(claim.claimed, 0, limit, 'claimed');
  const deferred = integer(claim.deferred, 0, claimed, 'deferred');
  const rawMembers = claim.members;
  if (!isUnknownArray(rawMembers)) throw new Error('Invalid archive members');
  const members = rawMembers.map((entry) => parseMember(entry));
  if (members.length !== claimed - deferred) throw new Error('Archive member count mismatch');
  return {
    now: instant(claim.now, 'archive time'),
    previousBatchAt: optionalInstant(claim.previousBatchAt, 'previous batch time'),
    claimed,
    deferred,
    members,
  };
}

export function parseArchiveApply(value: unknown): AppliedRecord {
  const applied = object(value, 'archive apply');
  keys(applied, ['noticed', 'archived', 'waiting', 'requeued'], 'archive apply');
  return {
    noticed: integer(applied.noticed, 0, 25, 'noticed'),
    archived: integer(applied.archived, 0, 25, 'archived'),
    waiting: integer(applied.waiting, 0, 25, 'waiting'),
    requeued: integer(applied.requeued, 0, 25, 'requeued'),
  };
}

function parseDecision(value: unknown): ArchiveBatchDecision {
  const decision = object(value, 'archive decision');
  const known = new Set([
    'organizationId', 'memberId', 'revision', 'action', 'nextActionAt', 'keptOn', 'anchorOn',
    'reason', 'keepsNotice', 'archiveOn',
  ]);
  if (Object.keys(decision).some((key) => !known.has(key))) throw new Error('Invalid archive decision keys');
  const rawAction = decision.action;
  if (!isArchiveAction(rawAction)) throw new Error('Invalid archive action');
  const action: ArchiveAction = rawAction;
  if (decision.nextActionAt !== null && decision.nextActionAt !== undefined
    && (!(decision.nextActionAt instanceof Date) || !Number.isFinite(decision.nextActionAt.getTime()))) {
    throw new Error('Invalid archive next action');
  }
  const nextActionAt = decision.nextActionAt instanceof Date ? decision.nextActionAt : null;
  const keptOn = decision.keptOn === null || decision.keptOn === undefined
    ? null : calendarDate(decision.keptOn, 'decision kept date');
  const anchorOn = decision.anchorOn === null || decision.anchorOn === undefined
    ? null : calendarDate(decision.anchorOn, 'decision anchor');
  let reason: ArchiveReason | null = null;
  if (decision.reason !== null && decision.reason !== undefined) {
    const rawReason = decision.reason;
    if (!isArchiveReason(rawReason)) throw new Error('Invalid archive reason');
    reason = rawReason;
  }
  if (decision.keepsNotice !== undefined && typeof decision.keepsNotice !== 'boolean') {
    throw new Error('Invalid keeps notice');
  }
  const keepsNotice = decision.keepsNotice === true;
  if (action === 'wait' && nextActionAt === null) throw new Error('Wait decision needs a date');
  if (action === 'notify') {
    if (nextActionAt === null || anchorOn === null || reason === null) throw new Error('Notify decision is incomplete');
  }
  if (decision.archiveOn !== null && decision.archiveOn !== undefined) calendarDate(decision.archiveOn, 'decision archive');
  return {
    organizationId: uuid(decision.organizationId, 'decision organization id'),
    memberId: uuid(decision.memberId, 'decision member id'),
    revision: uuid(decision.revision, 'decision revision'),
    action,
    anchorOn: anchorOn ?? '',
    reason: reason ?? 'never_subscribed',
    archiveOn: decision.archiveOn === null || decision.archiveOn === undefined
      ? null : calendarDate(decision.archiveOn, 'decision archive'),
    nextActionAt,
    keptOn,
    keepsNotice,
  };
}

function decisionPayload(decision: ArchiveBatchDecision) {
  return {
    organizationId: decision.organizationId,
    memberId: decision.memberId,
    revision: decision.revision,
    action: decision.action,
    nextActionAt: decision.nextActionAt === null ? null : decision.nextActionAt.toISOString(),
    keptOn: decision.keptOn,
    anchorOn: decision.anchorOn === '' ? null : decision.anchorOn,
    reason: decision.reason,
    keepsNotice: decision.keepsNotice,
  };
}

export async function processArchiveBatchDetailed(
  tx: postgres.TransactionSql,
  limit: number,
  decide: (members: readonly ArchiveWorkItem[], now: Date) => ArchiveBatchDecision[],
): Promise<ArchiveBatchSummary> {
  const claimRows = await tx<{ claim: unknown }[]>`
    SELECT private.claim_member_auto_archive_batch(${limit}::integer) AS claim
  `;
  if (claimRows.length !== 1) throw new Error('Archive claim returned no batch');
  const claim = parseArchiveClaim(claimRows[0]?.claim, limit);
  const decisions = decide(claim.members, claim.now);
  if (!Array.isArray(decisions) || decisions.length !== claim.members.length) {
    throw new Error('Archive decisions do not match the batch');
  }
  const parsed = decisions.map((decision) => parseDecision(decision));
  const applyRows = await tx<{ applied: unknown }[]>`
    SELECT private.apply_member_auto_archive_batch(${JSON.stringify(parsed.map(decisionPayload))}::jsonb) AS applied
  `;
  if (applyRows.length !== 1) throw new Error('Archive apply returned no result');
  const applied = parseArchiveApply(applyRows[0]?.applied);
  return {
    outcome: claim.claimed === limit ? 'more' : 'drained',
    claimed: claim.claimed,
    deferred: claim.deferred,
    noticed: applied.noticed,
    archived: applied.archived,
    waiting: applied.waiting,
    requeued: applied.requeued,
    previousBatchAt: claim.previousBatchAt,
  };
}

export async function processArchiveBatch(
  tx: postgres.TransactionSql,
  limit: number,
  decide: (members: readonly ArchiveWorkItem[], now: Date) => ArchiveBatchDecision[],
): Promise<'drained' | 'more'> {
  return (await processArchiveBatchDetailed(tx, limit, decide)).outcome;
}
