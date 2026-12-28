import { inArray, sql, type SQL } from 'drizzle-orm';
import { recordAuditEvent } from '../admin-provisioning/admin-audit.service.js';
import type { RbacRolloutState } from '../authorization/rbac-rollout.js';
import {
  customerPredicate,
  isCustomerPermissionEffective,
  type CustomerScope,
} from '../customer-domain/scope/customer-scope.js';
import type { DatabaseTransaction } from '../database/database.service.js';
import { customers, memberships, sites } from '../database/schema/index.js';

const MAX_SHOWN_DUPLICATES = 5;

type DuplicateCandidate = {
  fullName: string;
  phone: string | null;
  confirmedDuplicateIds?: readonly string[];
};

type PossibleDuplicate = {
  id: string;
  memberCode: string;
  fullName: string;
  firstName: string;
  lastName: string;
  siteId: string;
  siteName: string;
  samePhone: boolean;
  sameName: boolean;
  archived: boolean;
  membershipEndDate?: string | null;
};

export type PossibleDuplicates = { possibleDuplicates: PossibleDuplicate[] };

export type FoundDuplicate = PossibleDuplicate & { shown: boolean };

export function possibleDuplicatesColumn(
  scope: CustomerScope,
  candidate: DuplicateCandidate,
  rollout: RbacRolloutState,
): SQL<FoundDuplicate[] | null> {
  const { fullName, phone, confirmedDuplicateIds } = candidate;
  if (confirmedDuplicateIds === undefined) return sql<FoundDuplicate[] | null>`NULL::jsonb`;
  const samePhone = phone === null ? sql`false` : sql`coalesce(${customers.phone} = ${phone}, false)`;
  const nameKey = sql`(SELECT E'\\n' || form || E'\\n'
    FROM private.search_key(private.search_words(${fullName})) AS form WHERE length(form) > 1)`;
  const confirmed = confirmedDuplicateIds.length === 0
    ? sql`false`
    : inArray(customers.id, [...confirmedDuplicateIds]);
  const membershipEndDate = isCustomerPermissionEffective(
    scope, { resource: 'memberships', permission: 'memberships.read' }, rollout,
  )
    ? sql`, 'membershipEndDate', (
        SELECT max(membership.end_date) FROM ${memberships} AS membership
        WHERE membership.organization_id = ranked.organization_id AND membership.site_id = ranked.site_id
          AND membership.customer_id = ranked.id AND membership.status <> 'cancelled'
      )`
    : sql``;
  return sql<FoundDuplicate[] | null>`(
    SELECT jsonb_agg(jsonb_build_object(
      'id', ranked.id, 'memberCode', ranked.member_code::text,
      'fullName', ranked.full_name,
      'firstName', COALESCE(ranked.first_name, ranked.full_name),
      'lastName', COALESCE(ranked.last_name, ''),
      'siteId', ranked.site_id, 'siteName', site.name,
      'samePhone', ranked.same_phone, 'sameName', ranked.same_name, 'archived', ranked.archived_at IS NOT NULL,
      'shown', ranked.matched AND ranked.place <= ${MAX_SHOWN_DUPLICATES}
      ${membershipEndDate}
    ) ORDER BY ranked.place)
    FROM (
      SELECT found.*, found.same_phone OR found.same_name AS matched, row_number() OVER (
        ORDER BY (found.same_phone OR found.same_name) DESC, found.same_phone DESC, found.created_at DESC, found.id DESC
      ) AS place
      FROM (
        SELECT customers.id, customers.organization_id, customers.site_id, customers.member_code,
          customers.full_name, customers.first_name, customers.last_name, customers.created_at, customers.archived_at,
          ${samePhone} AS same_phone,
          coalesce(strpos(customers.search_key, ${nameKey}) > 0, false) AS same_name,
          ${confirmed} AS confirmed
        FROM ${customers}
        WHERE ${customerPredicate(scope, customers)}
      ) AS found
      WHERE found.same_phone OR found.same_name OR found.confirmed
    ) AS ranked
    JOIN ${sites} AS site ON site.organization_id = ranked.organization_id AND site.id = ranked.site_id
    WHERE ranked.place <= ${MAX_SHOWN_DUPLICATES} OR ranked.confirmed
  )`;
}

function toPossibleDuplicate(found: FoundDuplicate): PossibleDuplicate {
  return {
    id: found.id,
    memberCode: found.memberCode,
    fullName: found.fullName,
    firstName: found.firstName,
    lastName: found.lastName,
    siteId: found.siteId,
    siteName: found.siteName,
    samePhone: found.samePhone,
    sameName: found.sameName,
    archived: found.archived,
    ...(found.membershipEndDate === undefined ? {} : { membershipEndDate: found.membershipEndDate }),
  };
}

export function duplicateWarning(
  found: readonly FoundDuplicate[] | null | undefined,
  confirmedIds: readonly string[] = [],
): PossibleDuplicates | undefined {
  const shown = (found ?? []).filter((duplicate) => duplicate.shown);
  if (shown.every(({ id }) => confirmedIds.includes(id))) return undefined;
  return { possibleDuplicates: shown.map(toPossibleDuplicate) };
}

export function isDuplicateWarning(answer: object): answer is PossibleDuplicates {
  return 'possibleDuplicates' in answer;
}

export async function recordConfirmedDuplicates(
  tx: DatabaseTransaction,
  created: { organizationId: string; siteId: string; memberId: string; actorAuthUserId: string },
  found: readonly FoundDuplicate[] | null | undefined,
  confirmedIds: readonly string[] = [],
): Promise<void> {
  const duplicateCodes = (found ?? [])
    .filter(({ id }) => confirmedIds.includes(id))
    .map(({ memberCode }) => memberCode)
    .sort((left, right) => Number(left) - Number(right));
  if (duplicateCodes.length === 0) return;
  await recordAuditEvent(tx, {
    actorAuthUserId: created.actorAuthUserId,
    eventType: 'member.duplicate_confirmed',
    organizationId: created.organizationId,
    resourceType: 'member',
    resourceId: created.memberId,
    metadata: { duplicateCodes },
    history: { category: 'member', siteId: created.siteId, memberId: created.memberId },
  });
}
