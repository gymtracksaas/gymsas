import { date } from '../customer-domain/validation/scalars.js';
import { addCalendarDays, calendarAnniversary, siteDate } from '../payments/calendar.js';

export type ArchiveCandidate = {
  registeredOn: string;
  coverageEndsOn: string | null;
  returnedOn: string | null;
  keptOn: string | null;
  archived: boolean;
  organizationStatus: 'active' | 'suspended' | 'provisioning';
  revision: string;
  notice: { revision: string; deliveredAt: Date } | null;
};

const noticePeriodMs = 7 * 24 * 60 * 60 * 1000;

export function archiveSchedule(member: ArchiveCandidate) {
  let anchor = date(member.registeredOn);
  for (const value of [member.coverageEndsOn, member.returnedOn, member.keptOn]) {
    if (value !== null && date(value) > anchor) anchor = value;
  }
  const archiveOn = calendarAnniversary(anchor, 6);
  return { archiveOn, notifyOn: addCalendarDays(archiveOn, -7) };
}

export function decideArchive(member: ArchiveCandidate, now: Date) {
  if (member.archived !== false || member.organizationStatus !== 'active') return { action: 'skip' } as const;
  if (!member.revision) throw new Error('Missing archive revision');
  const today = siteDate(now, 'Africa/Casablanca');
  const { archiveOn, notifyOn } = archiveSchedule(member);
  if (today < notifyOn) return { action: 'wait', until: notifyOn } as const;
  const notice = member.notice;
  if (!notice || notice.revision !== member.revision) {
    return { action: 'notify', archiveOn, notBefore: new Date(now.getTime() + noticePeriodMs) } as const;
  }
  const eligibleAt = notice.deliveredAt.getTime() + noticePeriodMs;
  if (!Number.isFinite(eligibleAt)) throw new Error('Invalid notice time');
  if (today < archiveOn || now.getTime() < eligibleAt) {
    return { action: 'wait', until: archiveOn, notBefore: new Date(eligibleAt) } as const;
  }
  return { action: 'archive' } as const;
}
