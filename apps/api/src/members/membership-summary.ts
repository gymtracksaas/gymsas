import { sql, type SQL } from 'drizzle-orm';
import type { RbacRolloutState } from '../authorization/rbac-rollout.js';
import { isCustomerPermissionEffective, type CustomerScope } from '../customer-domain/scope/customer-scope.js';

type MembershipSummary = {
  membershipId: string | null;
  membershipStatus: 'active' | 'expired' | 'suspended' | null;
  membershipStartDate: string | null;
  membershipEndDate: string | null;
  membershipEnded: boolean | null;
  payment: 'paid' | 'unpaid' | 'free' | 'unrecorded';
  imported: boolean;
  dueMembershipId: string | null;
  duePeriodId: string | null;
  dueAmountMinor: string | null;
};

export type WithMembershipSummary = { membershipSummary?: MembershipSummary | null };

export function canReadMembershipSummary(scope: CustomerScope, rollout: RbacRolloutState): boolean {
  return isCustomerPermissionEffective(scope, { resource: 'memberships', permission: 'memberships.read' }, rollout)
    && isCustomerPermissionEffective(scope, { resource: 'memberships', permission: 'periods.read' }, rollout);
}

export function noMembershipPredicate(): SQL {
  return sql`NOT EXISTS (
    SELECT 1 FROM app.memberships AS membership
    WHERE membership.organization_id = customers.organization_id
      AND membership.customer_id = customers.id
      AND membership.status <> 'cancelled'
  )`;
}

export function membershipSummaryColumn(): SQL<MembershipSummary | null> {
  return sql<MembershipSummary | null>`(
    SELECT CASE WHEN latest.id IS NULL AND debt.id IS NULL THEN NULL ELSE jsonb_build_object(
      'membershipId', latest.id,
      'membershipStatus', latest.status,
      'membershipStartDate', latest.start_date::text,
      'membershipEndDate', latest.end_date::text,
      'membershipEnded', latest.end_date < (now() AT TIME ZONE latest.timezone)::date,
      'imported', COALESCE(latest.imported_from_file, false),
      'payment', CASE
        WHEN debt.id IS NOT NULL THEN 'unpaid'
        WHEN covered.status = 'exempt' THEN 'free'
        WHEN covered.status = 'expected' THEN 'paid'
        ELSE 'unrecorded'
      END,
      'dueMembershipId', debt.membership_id,
      'duePeriodId', debt.id,
      'dueAmountMinor', debt.price_minor::text
    ) END
    FROM (SELECT 1) AS one_member
    LEFT JOIN LATERAL (
      SELECT membership.id, membership.status, membership.start_date, membership.end_date,
        membership.imported_from_file, site.timezone
      FROM app.memberships AS membership
      JOIN app.sites AS site
        ON site.organization_id = membership.organization_id AND site.id = membership.site_id
      WHERE membership.organization_id = customers.organization_id
        AND membership.site_id = customers.site_id
        AND membership.customer_id = customers.id
        AND membership.status <> 'cancelled'
      ORDER BY membership.end_date DESC, membership.created_at DESC, membership.id DESC
      LIMIT 1
    ) AS latest ON true
    LEFT JOIN LATERAL (
      SELECT period.status
      FROM app.membership_periods AS period
      WHERE period.organization_id = customers.organization_id
        AND period.membership_id = latest.id
        AND period.status <> 'cancelled'
      ORDER BY period.starts_on DESC, period.id DESC
      LIMIT 1
    ) AS covered ON true
    LEFT JOIN LATERAL (
      SELECT period.id, period.membership_id, period.price_minor
      FROM app.membership_periods AS period
      WHERE period.organization_id = customers.organization_id
        AND period.site_id = customers.site_id
        AND period.customer_id = customers.id
        AND period.status = 'expected'
        AND NOT EXISTS (
          SELECT 1 FROM app.period_settlements AS settlement
          WHERE settlement.organization_id = period.organization_id
            AND settlement.membership_period_id = period.id
        )
      ORDER BY period.due_date, period.created_at, period.id
      LIMIT 1
    ) AS debt ON true
  )`;
}
