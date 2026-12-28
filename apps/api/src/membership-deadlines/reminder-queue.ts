import { invalidRequest } from '../customer-domain/errors/customer-domain.error.js';
import { required } from '../customer-domain/validation/body.js';
import { enumValue, uuid } from '../customer-domain/validation/scalars.js';
import type { DeadlineRow } from './membership-deadlines.service.js';
import { reminderStatus, type MessageCheckRow } from './message-check.js';

export const REMINDER_QUEUE_MAX_ROWS = 500;

const REMINDER_STATE_REQUIRED = ['view', 'siteId', 'owed'] as const;
export const REMINDER_STATE_QUERY = [...REMINDER_STATE_REQUIRED, 'periodId'] as const;

type ReminderPerson = Pick<DeadlineRow, 'membershipId' | 'memberId' | 'siteId' | 'periodId' | 'name' | 'phone' | 'amountMinor'>;

export type ReminderQueue = { items: ReminderPerson[]; hasMore: boolean };

export type ReminderSubject = {
  view: 'today' | 'upcoming' | 'overdue' | 'expired';
  siteId: string;
  periodId: string | null;
  owed: boolean;
};

type SkipReason = 'paid' | 'renewed' | 'moved' | 'cancelled' | 'gone';

export type ReminderState =
  | { result: 'current'; item: DeadlineRow }
  | { result: 'skipped'; reason: SkipReason };

export type ReminderStateRow = MessageCheckRow & { siteId: string };

export function reminderStateInput(query: Record<string, string>): ReminderSubject {
  required(query, REMINDER_STATE_REQUIRED);
  const view = enumValue(['today', 'upcoming', 'overdue', 'expired'])(query.view);
  const periodId = query.periodId === undefined ? null : uuid(query.periodId);
  if (view === 'overdue' && periodId === null) invalidRequest();
  return { view, siteId: uuid(query.siteId), periodId, owed: enumValue(['true', 'false'])(query.owed) === 'true' };
}

export function reminderPeople(rows: readonly DeadlineRow[]): ReminderPerson[] {
  const people = new Map<string, DeadlineRow>();
  for (const row of rows) {
    const kept = people.get(row.memberId);
    if (!kept || (kept.amountMinor === null && row.date > kept.date)) people.set(row.memberId, row);
  }
  return Array.from(people.values(), ({ membershipId, memberId, siteId, periodId, name, phone, amountMinor }) =>
    ({ membershipId, memberId, siteId, periodId, name, phone, amountMinor }));
}

export function skipReason(row: ReminderStateRow, subject: ReminderSubject, readsPeriods: boolean): SkipReason | null {
  if (row.siteId !== subject.siteId) return 'moved';
  const overdue = subject.view === 'overdue';
  if (overdue && row.periodStatus === null) return 'gone';
  const owes = readsPeriods && row.periodStatus === 'expected' && row.settlementId === null;
  const status = reminderStatus(row, overdue ? 'payment-due' : 'membership-end', owes);
  if (status === 'cancelled') return 'cancelled';
  if (status === 'renewed' || (subject.view === 'expired' && row.hasSuccessor)) return 'renewed';
  const paid = overdue
    ? row.settlementId !== null
    : subject.owed && readsPeriods && row.periodStatus !== null && !owes;
  return paid ? 'paid' : null;
}
