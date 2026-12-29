import { and, desc, eq, ne, sql } from 'drizzle-orm';
import type { AuthenticatedUser } from '../auth/auth-user.js';
import type { RbacRolloutState } from '../authorization/rbac-rollout.js';
import { CustomerDomainError, invalidRequest } from '../customer-domain/errors/customer-domain.error.js';
import { translateCustomerDatabaseError } from '../customer-domain/errors/database-errors.js';
import {
  customerPredicate,
  deferredInput,
  isCustomerPermissionEffective,
  withCustomerWrite,
  type CustomerPermissionCoGrant,
  type CustomerScope,
} from '../customer-domain/scope/customer-scope.js';
import { bodyRecord, required } from '../customer-domain/validation/body.js';
import { enumValue, nullable, uuid } from '../customer-domain/validation/scalars.js';
import type { DatabaseService, DatabaseTransaction } from '../database/database.service.js';
import { customers } from '../database/schema/customers.schema.js';
import {
  memberReminderKinds,
  memberReminderLanguages,
  memberReminders,
} from '../database/schema/member-reminders.schema.js';
import { membershipPeriods } from '../database/schema/membership-periods.schema.js';
import { memberships } from '../database/schema/memberships.schema.js';
import { staffMemberships } from '../database/schema/staff-memberships.schema.js';
import { recordCommand, replay } from '../payments/idempotency.js';
import { memberArchived } from '../members/member-archive.js';
import { idempotencyKey } from '../payments/validation.js';
import { runObservedDatabaseTransaction } from '../telemetry/telemetry.database.js';

const PROFILE_REMINDERS = 5;
const MAX_SENDER_NAME_LENGTH = 120;

export type ReminderKind = (typeof memberReminderKinds)[number];

export type Reminder = {
  id: string;
  kind: ReminderKind;
  language: (typeof memberReminderLanguages)[number];
  subjectDate: string;
  sentAt: string;
  sentByName: string | null;
};

type ReminderRow = Omit<Reminder, 'sentAt'> & { sentAt: Date | string };

const membersRead = { resource: 'members', permission: 'members.read' } as const;
const membershipsRead = { resource: 'memberships', permission: 'memberships.read' } as const;
const periodsRead = { resource: 'memberships', permission: 'periods.read' } as const;

const reminderColumns = {
  id: memberReminders.id,
  kind: memberReminders.kind,
  language: memberReminders.language,
  subjectDate: memberReminders.subjectDate,
  sentAt: memberReminders.sentAt,
  sentByName: memberReminders.sentByName,
};

export const reminderKind = enumValue(memberReminderKinds);
const reminderLanguage = enumValue(memberReminderLanguages);

export function reminderInput(value: unknown) {
  const keys = ['kind', 'language', 'periodId'];
  const body = bodyRecord(value, keys);
  required(body, keys);
  const kind = reminderKind(body.kind);
  const language = reminderLanguage(body.language);
  const periodId = nullable(uuid)(body.periodId);
  if (kind === 'overdue' && periodId === null) invalidRequest();
  return { kind, language, periodId };
}

export function toReminder(row: ReminderRow): Reminder {
  return {
    id: row.id,
    kind: row.kind,
    language: row.language,
    subjectDate: row.subjectDate,
    sentAt: new Date(row.sentAt).toISOString(),
    sentByName: row.sentByName,
  };
}

export function lastReminderCoGrants(kind: ReminderKind): readonly CustomerPermissionCoGrant[] {
  return kind === 'overdue' ? [membershipsRead, periodsRead] : [membershipsRead];
}

async function insertReminder(
  tx: DatabaseTransaction,
  scope: CustomerScope,
  actorAuthUserId: string,
  reminder: { membershipId: string } & ReturnType<typeof reminderInput>,
): Promise<Reminder> {
  const { membershipId, kind, language, periodId } = reminder;
  const subjectDate = kind === 'overdue' ? membershipPeriods.dueDate : memberships.endDate;
  const [row] = await runObservedDatabaseTransaction('member_reminder_insert', async () => tx.execute<ReminderRow>(sql`
    INSERT INTO app.member_reminders (
      organization_id, customer_id, membership_id, period_id, kind, language, subject_date,
      sent_by_auth_user_id, sent_by_name
    )
    SELECT ${memberships.organizationId}, ${memberships.customerId}, ${memberships.id}, ${membershipPeriods.id},
      ${kind}::text, ${language}::text, ${subjectDate}, ${staffMemberships.authUserId},
      NULLIF(left(btrim(${staffMemberships.displayName}), ${MAX_SENDER_NAME_LENGTH}::integer), '')
    FROM ${memberships}
    JOIN ${customers} ON ${customers.organizationId} = ${memberships.organizationId}
      AND ${customers.siteId} = ${memberships.siteId}
      AND ${customers.id} = ${memberships.customerId}
    JOIN ${staffMemberships} ON ${staffMemberships.organizationId} = ${memberships.organizationId}
      AND ${staffMemberships.authUserId} = ${actorAuthUserId}::uuid
      AND ${staffMemberships.revokedAt} IS NULL
    LEFT JOIN ${membershipPeriods} ON ${membershipPeriods.organizationId} = ${memberships.organizationId}
      AND ${membershipPeriods.membershipId} = ${memberships.id}
      AND ${membershipPeriods.id} = ${periodId}::uuid
    WHERE ${customerPredicate(scope, memberships)}
      AND ${memberArchived(false)}
      AND ${memberships.id} = ${membershipId}::uuid
      AND (${periodId}::uuid IS NULL OR ${membershipPeriods.id} IS NOT NULL)
    RETURNING id, kind, language, subject_date::text AS "subjectDate", sent_at AS "sentAt",
      sent_by_name AS "sentByName"
  `));
  if (!row) throw new CustomerDomainError('NOT_FOUND');
  return toReminder(row);
}

async function savedReminder(tx: DatabaseTransaction, scope: CustomerScope, id: string): Promise<Reminder> {
  const [row] = await tx.select(reminderColumns).from(memberReminders)
    .innerJoin(customers, and(
      eq(customers.organizationId, memberReminders.organizationId),
      eq(customers.id, memberReminders.customerId),
    ))
    .where(and(customerPredicate(scope, customers), eq(memberReminders.id, id)));
  if (!row) throw new CustomerDomainError('NOT_FOUND');
  return toReminder(row);
}

export async function confirmReminder(
  database: DatabaseService,
  rbacRollout: RbacRolloutState,
  user: AuthenticatedUser,
  request: { organizationHeader: unknown; membershipId: unknown; key: unknown; body: unknown },
): Promise<Reminder> {
  const deferred = deferredInput(() => ({
    membershipId: uuid(request.membershipId),
    key: idempotencyKey(request.key),
    input: reminderInput(request.body),
  }));
  try {
    return await withCustomerWrite(database, user, {
      organizationHeader: request.organizationHeader,
      ...membershipsRead,
      alsoRequireAcross: () => deferred.value().input.kind === 'overdue' ? [membersRead, periodsRead] : [membersRead],
      rbacRollout,
    }, async (tx, scope) => {
      const { membershipId, key, input } = deferred.value();
      const command = {
        organizationId: scope.organizationId, actorAuthUserId: user.id, operation: 'member.reminder_confirmed', key,
      };
      const { resourceId, hash } = await replay(tx, command, { membershipId, ...input });
      if (resourceId !== undefined) return savedReminder(tx, scope, resourceId);
      const periodId = isCustomerPermissionEffective(scope, periodsRead, rbacRollout) ? input.periodId : null;
      const reminder = await insertReminder(tx, scope, user.id, { membershipId, ...input, periodId });
      await recordCommand(tx, command, hash, 'member_reminder', reminder.id);
      return reminder;
    }, deferred.validate);
  } catch (error) {
    throw translateCustomerDatabaseError(error);
  }
}

export async function lastReminder(
  tx: DatabaseTransaction,
  scope: CustomerScope,
  memberId: string,
  kind: ReminderKind,
): Promise<Reminder | null> {
  const [row] = await runObservedDatabaseTransaction('member_last_reminder', async () => tx
    .select({ memberId: customers.id, reminder: reminderColumns })
    .from(customers)
    .leftJoin(memberReminders, and(
      eq(memberReminders.organizationId, customers.organizationId),
      eq(memberReminders.customerId, customers.id),
      eq(memberReminders.kind, kind),
      sql`${memberReminders.sentAt} > now() - interval '24 hours'`,
    ))
    .where(and(customerPredicate(scope, customers), eq(customers.id, memberId)))
    .orderBy(desc(memberReminders.sentAt), desc(memberReminders.id))
    .limit(1));
  if (!row) throw new CustomerDomainError('NOT_FOUND');
  return row.reminder && toReminder(row.reminder);
}

export function canReadReminders(scope: CustomerScope, rbacRollout: RbacRolloutState): boolean {
  return isCustomerPermissionEffective(scope, membershipsRead, rbacRollout);
}

export async function recentReminders(
  tx: DatabaseTransaction,
  scope: CustomerScope,
  memberId: string,
  rbacRollout: RbacRolloutState,
): Promise<Reminder[]> {
  const readsPeriods = isCustomerPermissionEffective(scope, periodsRead, rbacRollout);
  const rows = await runObservedDatabaseTransaction('member_recent_reminders', async () => tx
    .select(reminderColumns)
    .from(memberReminders)
    .where(and(
      eq(memberReminders.organizationId, scope.organizationId),
      eq(memberReminders.customerId, memberId),
      readsPeriods ? undefined : ne(memberReminders.kind, 'overdue'),
    ))
    .orderBy(desc(memberReminders.sentAt), desc(memberReminders.id))
    .limit(PROFILE_REMINDERS));
  return rows.map(toReminder);
}
