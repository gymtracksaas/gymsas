import { sql } from 'drizzle-orm';
import { memberships, sites } from '../database/schema/index.js';
import { toMembership } from '../customer-domain/contracts/resources.js';
import type { EffectiveMembershipStatus, MembershipRead, MembershipValidity } from '../customer-domain/contracts/membership-validity.js';

/** Reuse one instant for both SQL filtering and the returned site's date. */
export function membershipValiditySelection(evaluatedAt: Date) {
  const localDate = sql`(${evaluatedAt.toISOString()}::timestamptz AT TIME ZONE ${sites.timezone})::date`;
  return {
    status: sql<EffectiveMembershipStatus>`CASE
      WHEN ${memberships.status} <> 'active' THEN ${memberships.status}
      WHEN ${localDate} < ${memberships.startDate} THEN 'scheduled'
      WHEN ${localDate} > ${memberships.endDate} THEN 'expired'
      ELSE 'active'
    END`,
    localDate: sql<string>`(${localDate})::text`,
    timezone: sites.timezone,
  };
}

export function toMembershipRead(
  row: typeof memberships.$inferSelect,
  validity: Omit<MembershipValidity, 'evaluatedAt'>,
  evaluatedAt: Date,
): MembershipRead {
  return { ...toMembership(row), validity: { ...validity, evaluatedAt: evaluatedAt.toISOString() } };
}
