import { date } from '../customer-domain/validation/scalars.js';
import { addCalendarDays, calendarAnniversary, casablancaMidnight, siteDate } from '../payments/calendar.js';

export type ArchiveReason = 'coverage_ended' | 'never_subscribed' | 'returned' | 'kept';
export type ArchiveAction = 'remove' | 'park' | 'wait' | 'notify' | 'archive';

export type ArchiveCandidate = {
  registeredOn: string;
  coverageEndsOn: string | null;
  returnedOn: string | null;
  keptOn: string | null;
  paidOn?: string | null;
  archived: boolean;
  organizationStatus: 'active' | 'suspended' | 'provisioning';
  revision: string;
  notice: { revision: string; deliveredAt: Date } | null;
};

export type ArchiveWorkItem = ArchiveCandidate & { organizationId: string; memberId: string };

export type ArchiveSchedule = {
  anchorOn: string;
  reason: ArchiveReason;
  archiveOn: string;
  notifyOn: string;
};

export type ArchiveDecision = {
  action: ArchiveAction;
  anchorOn: string;
  reason: ArchiveReason;
  archiveOn: string | null;
  nextActionAt: Date | null;
  keptOn: string | null;
  keepsNotice: boolean;
};

export type ArchiveBatchDecision = Pick<ArchiveWorkItem, 'organizationId' | 'memberId' | 'revision'> & ArchiveDecision;

const noticePeriodMs = 7 * 24 * 60 * 60 * 1000;
const reasonValues: readonly ArchiveReason[] = ['coverage_ended', 'never_subscribed', 'returned', 'kept'];

function latestDate(values: readonly { value: string | null | undefined; reason: ArchiveReason }[]) {
  let anchor = '';
  let reason: ArchiveReason = 'never_subscribed';
  for (const entry of values) {
    if (entry.value === null || entry.value === undefined) continue;
    const validated = date(entry.value);
    if (validated > anchor) anchor = validated;
  }
  const coverage = values.find((entry) => entry.reason === 'coverage_ended')?.value ?? null;
  if (coverage !== null && date(coverage) === anchor) return { anchorOn: anchor, reason: 'coverage_ended' as const };
  const returned = values.find((entry) => entry.reason === 'returned')?.value ?? null;
  if (returned !== null && date(returned) === anchor) return { anchorOn: anchor, reason: 'returned' as const };
  const kept = values.find((entry) => entry.reason === 'kept')?.value ?? null;
  const paid = values.filter((entry) => entry.reason === 'kept').at(-1)?.value ?? null;
  if ((kept !== null && date(kept) === anchor) || (paid !== null && date(paid) === anchor)) {
    reason = 'kept';
  } else {
    reason = 'never_subscribed';
  }
  return { anchorOn: anchor, reason };
}

export function archiveSchedule(member: ArchiveCandidate): ArchiveSchedule {
  const { anchorOn, reason } = latestDate([
    { value: member.registeredOn, reason: 'never_subscribed' },
    { value: member.coverageEndsOn, reason: 'coverage_ended' },
    { value: member.returnedOn, reason: 'returned' },
    { value: member.keptOn, reason: 'kept' },
    { value: member.paidOn ?? null, reason: 'kept' },
  ]);
  const archiveOn = calendarAnniversary(anchorOn, 6);
  return { anchorOn, reason, archiveOn, notifyOn: addCalendarDays(archiveOn, -8) };
}

function laterDate(left: string, right: string): string {
  return left >= right ? left : right;
}

function laterInstant(left: Date, right: Date): Date {
  return left.getTime() >= right.getTime() ? left : right;
}

function validNotice(member: ArchiveCandidate) {
  const notice = member.notice;
  if (notice === null || notice.revision !== member.revision) return null;
  if (!(notice.deliveredAt instanceof Date) || !Number.isFinite(notice.deliveredAt.getTime())) {
    throw new Error('Invalid notice time');
  }
  if ((member.paidOn ?? null) !== null) return null;
  return notice;
}

export function decideArchive(member: ArchiveCandidate, now: Date): ArchiveDecision {
  if (!Number.isFinite(now.getTime())) throw new Error('Invalid archive time');
  const schedule = archiveSchedule(member);
  const garderOn = member.keptOn === null ? null : date(member.keptOn);
  const paidOn = member.paidOn === null || member.paidOn === undefined ? null : date(member.paidOn);
  const keptOn = garderOn === null || paidOn === null ? garderOn ?? paidOn : laterDate(garderOn, paidOn);
  if (member.archived !== false) {
    return {
      action: 'remove', anchorOn: schedule.anchorOn, reason: schedule.reason, archiveOn: null,
      nextActionAt: null, keptOn, keepsNotice: false,
    };
  }
  if (member.organizationStatus !== 'active') {
    return {
      action: 'park', anchorOn: schedule.anchorOn, reason: schedule.reason, archiveOn: schedule.archiveOn,
      nextActionAt: null, keptOn, keepsNotice: false,
    };
  }
  if (!member.revision) throw new Error('Missing archive revision');
  const today = siteDate(now, 'Africa/Casablanca');
  const notice = validNotice(member);
  if (notice !== null) {
    const noticeDate = siteDate(notice.deliveredAt, 'Africa/Casablanca');
    const noticeArchiveOn = addCalendarDays(noticeDate, 8);
    const effectiveArchiveOn = laterDate(schedule.archiveOn, noticeArchiveOn);
    const eligibleAt = new Date(notice.deliveredAt.getTime() + noticePeriodMs);
    if (!Number.isFinite(eligibleAt.getTime())) throw new Error('Invalid notice time');
    if (schedule.archiveOn <= noticeArchiveOn) {
      if (today >= effectiveArchiveOn && now.getTime() >= eligibleAt.getTime()) {
        return {
          action: 'archive', anchorOn: schedule.anchorOn, reason: schedule.reason, archiveOn: effectiveArchiveOn,
          nextActionAt: null, keptOn, keepsNotice: false,
        };
      }
      return {
        action: 'wait', anchorOn: schedule.anchorOn, reason: schedule.reason, archiveOn: effectiveArchiveOn,
        nextActionAt: laterInstant(casablancaMidnight(effectiveArchiveOn), eligibleAt),
        keptOn, keepsNotice: true,
      };
    }
  }
  if (today < schedule.notifyOn) {
    return {
      action: 'wait', anchorOn: schedule.anchorOn, reason: schedule.reason, archiveOn: schedule.archiveOn,
      nextActionAt: casablancaMidnight(schedule.notifyOn), keptOn, keepsNotice: false,
    };
  }
  const noticeArchiveOn = laterDate(schedule.archiveOn, addCalendarDays(today, 8));
  const eligibleAt = new Date(now.getTime() + noticePeriodMs);
  return {
    action: 'notify', anchorOn: schedule.anchorOn, reason: schedule.reason, archiveOn: noticeArchiveOn,
    nextActionAt: laterInstant(casablancaMidnight(noticeArchiveOn), eligibleAt),
    keptOn, keepsNotice: false,
  };
}

export function isArchiveReason(value: unknown): value is ArchiveReason {
  return typeof value === 'string' && reasonValues.some((reason) => reason === value);
}

export function isArchiveAction(value: unknown): value is ArchiveAction {
  return value === 'remove' || value === 'park' || value === 'wait' || value === 'notify' || value === 'archive';
}
