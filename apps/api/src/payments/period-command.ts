import { randomUUID } from 'node:crypto';
import { and, eq, sql } from 'drizzle-orm';
import type { DatabaseTransaction } from '../database/database.service.js';
import { customers, memberships } from '../database/schema/index.js';
import {
  customerPredicate,
  type CustomerScope,
} from '../customer-domain/scope/customer-scope.js';
import { CustomerDomainError } from '../customer-domain/errors/customer-domain.error.js';
import { addCalendarDays, calendarAnniversary, conflict } from './calendar.js';
import { payloadHash, recordCommands, replay, type CommandIdentity, type CommandRecord } from './idempotency.js';
import { readPeriod } from './financial-read.service.js';
import type { PaidOffer, PlanOffer } from '../offers/plan-offers.js';
import type { CreatePeriod } from './validation.js';

export async function generatePeriod(
  tx: DatabaseTransaction,
  scope: CustomerScope,
  command: CommandIdentity,
  input: CreatePeriod,
) {
  const previous = await replay(tx, command, input);
  if (previous.resourceId !== undefined)
    return readPeriod(tx, scope, previous.resourceId);
  const [membership] = await tx
    .select()
    .from(memberships)
    .where(
      and(
        customerPredicate(scope, memberships),
        eq(memberships.id, input.membershipId),
      ),
    );
  if (!membership) throw new CustomerDomainError('NOT_FOUND');
  const [member] = await tx
    .select({ status: customers.status, archivedAt: customers.archivedAt })
    .from(customers)
    .where(
      and(
        customerPredicate(scope, customers),
        eq(customers.id, membership.customerId),
      ),
    );
  if (member?.archivedAt) throw new CustomerDomainError('MEMBER_ARCHIVED');
  const period = await insertPeriod(tx, scope, command, input, previous.hash, membership, member?.status, false);
  return readPeriod(tx, scope, period.id);
}

export async function createInitialPeriod(
  tx: DatabaseTransaction,
  scope: CustomerScope,
  command: CommandIdentity,
  membership: typeof memberships.$inferSelect,
  memberStatus: string,
  exemptReason: string | null,
  alsoRecord: readonly CommandRecord[] = [],
  offer?: PlanOffer,
) {
  const periodCommand = { ...command, key: randomUUID(), operation: 'membership-period.create' };
  const input = { membershipId: membership.id, periodIndex: 0, exemptReason };
  return insertPeriod(tx, scope, periodCommand, input, payloadHash(input), membership, memberStatus, true, alsoRecord, offer);
}

async function insertPeriod(
  tx: DatabaseTransaction,
  scope: CustomerScope,
  command: CommandIdentity,
  input: CreatePeriod,
  hash: string,
  membership: typeof memberships.$inferSelect,
  memberStatus: string | undefined,
  newMembership: boolean,
  alsoRecord: readonly CommandRecord[] = [],
  offer?: PlanOffer,
) {
  if (membership.importedFromFile) conflict();
  if (
    memberStatus !== 'active' ||
    membership.status === 'cancelled' ||
    membership.status === 'suspended'
  )
    conflict();
  if (
    membership.currency !== 'MAD' ||
    membership.calendarRuleId !== 'calendar_anniversary_v1'
  )
    conflict();
  const offset = input.periodIndex * membership.intervalMonths;
  const endOffset = offset + membership.intervalMonths;
  const calendar = {
    startsOn: calendarAnniversary(membership.startDate, offset),
    endsOnExclusive: calendarAnniversary(membership.startDate, endOffset),
  };
  const shiftedDates = newMembership ? [] : await tx.execute<typeof calendar>(sql`
    SELECT starts_on::text AS "startsOn", ends_on_exclusive::text AS "endsOnExclusive"
    FROM private.membership_shifted_dates(
      ${scope.organizationId}::uuid, ${membership.id}::uuid,
      ${offset}::integer, ${endOffset}::integer
    )
  `);
  const { startsOn, endsOnExclusive } = shiftedDates.at(0) ?? calendar;
  // Do not silently prorate a partial legacy agreement or extend its validity.
  if (
    startsOn > membership.endDate ||
    addCalendarDays(endsOnExclusive, -1) > membership.endDate
  )
    conflict();
  const zeroPrice = membership.priceMinor === 0n;
  if (zeroPrice !== (input.exemptReason !== null)) conflict();
  const normalMinor = membership.priceMinor.toString();
  const priceMinor = offer?.priceMinor ?? normalMinor;
  const paidOffer: PaidOffer | undefined = offer && { name: offer.name, originalMinor: normalMinor };
  const [row] = await tx.execute<{ id: string; status: string; createdAt: Date | string }>(sql`
    INSERT INTO app.membership_periods (organization_id,site_id,customer_id,membership_id,
      starts_on,ends_on_exclusive,due_date,price_minor,status,exempt_reason,offer_id)
    VALUES (${scope.organizationId},${membership.siteId},${membership.customerId},${membership.id},
      ${startsOn},${endsOnExclusive},${startsOn},${priceMinor},
      ${zeroPrice ? 'exempt' : 'expected'},${input.exemptReason},${offer?.id ?? null})
    RETURNING id, status, created_at AS "createdAt"
  `);
  await recordCommands(tx, [{ command, hash, resourceType: 'membership_period', resourceId: row.id }, ...alsoRecord]);
  return {
    id: row.id,
    status: row.status,
    priceMinor,
    createdAt: row.createdAt instanceof Date ? row.createdAt : new Date(row.createdAt),
    ...(paidOffer ? { offer: paidOffer } : {}),
  };
}
