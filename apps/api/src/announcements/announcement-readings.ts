import { and, eq, isNull, lte, sql, type SQL } from 'drizzle-orm';
import { CustomerDomainError } from '../customer-domain/errors/customer-domain.error.js';
import type { CustomerScope } from '../customer-domain/scope/customer-scope.js';
import type { Pagination } from '../customer-domain/validation/query.js';
import type { DatabaseTransaction } from '../database/database.service.js';
import { announcementReads, announcements } from '../database/schema/announcements.schema.js';
import { currentRecipientOf, receivesAnnouncement, storedAudience } from './announcement-audience.js';

function actorMembershipId(scope: CustomerScope): string {
  if (!scope.membershipId) throw new CustomerDomainError('FORBIDDEN', 'permission_denied');
  return scope.membershipId;
}

export function ownReading(scope: CustomerScope): SQL | undefined {
  return and(
    eq(announcementReads.organizationId, scope.organizationId),
    eq(announcementReads.staffMembershipId, actorMembershipId(scope)),
    eq(announcementReads.announcementId, announcements.id),
  );
}

export const unreadAnnouncement = sql`(${announcements.readsTracked} AND ${announcementReads.announcementId} IS NULL)`;

export const readState = sql<boolean | null>`CASE WHEN ${announcements.readsTracked} THEN ${announcementReads.announcementId} IS NOT NULL END`;

export async function recordReading(
  tx: DatabaseTransaction,
  scope: CustomerScope,
  announcementId: string,
  receivable: SQL | undefined,
): Promise<{ id: string }> {
  const [recorded] = await tx.execute(sql`
    INSERT INTO app.announcement_reads (organization_id, announcement_id, staff_membership_id)
    SELECT ${announcements.organizationId}, ${announcements.id}, ${actorMembershipId(scope)}::uuid
    FROM ${announcements}
    WHERE ${and(receivable, eq(announcements.id, announcementId), eq(announcements.readsTracked, true))}
    ON CONFLICT DO NOTHING
    RETURNING announcement_id
  `);
  if (recorded) return { id: announcementId };
  const [earlier] = await tx.select({ id: announcementReads.announcementId }).from(announcementReads).where(and(
    eq(announcementReads.organizationId, scope.organizationId),
    eq(announcementReads.staffMembershipId, actorMembershipId(scope)),
    eq(announcementReads.announcementId, announcementId),
  ));
  if (!earlier) throw new CustomerDomainError('NOT_FOUND');
  return earlier;
}

export function receivableIn(scope: CustomerScope, authUserId: string) {
  return and(eq(announcements.organizationId, scope.organizationId), isNull(announcements.withdrawnAt),
    lte(announcements.publishedAt, sql`now()`),
    sql`(${announcements.expiresAt} IS NULL OR ${announcements.expiresAt} > now())`,
    scope.role === 'owner' ? undefined : sql`EXISTS (
      SELECT 1 FROM app.staff_memberships AS m
      WHERE m.organization_id = ${scope.organizationId} AND m.auth_user_id = ${authUserId} AND m.revoked_at IS NULL
        AND ${receivesAnnouncement(storedAudience('announcements'))}
    )`);
}

export async function readTrackedAnnouncementsUntil(
  tx: DatabaseTransaction,
  scope: CustomerScope,
  authUserId: string,
  until: string,
): Promise<void> {
  await tx.execute(sql`
    INSERT INTO app.announcement_reads (organization_id, announcement_id, staff_membership_id)
    SELECT ${announcements.organizationId}, ${announcements.id}, ${actorMembershipId(scope)}::uuid
    FROM ${announcements}
    WHERE ${and(receivableIn(scope, authUserId), eq(announcements.readsTracked, true))}
      AND ${announcements.publishedAt} <= ${until}::timestamptz
    ON CONFLICT DO NOTHING
  `);
}

const readingOf = (announcement: 'a' | 'announcements') => sql`r.organization_id = m.organization_id
  AND r.staff_membership_id = m.id AND r.announcement_id = ${sql.raw(announcement)}.id`;

export const readingCounts = sql<{ recipients: number; read: number } | null>`CASE WHEN ${announcements.readsTracked} THEN (
  SELECT jsonb_build_object('recipients', count(*), 'read', count(r.announcement_id))
  FROM app.staff_memberships AS m
  LEFT JOIN app.announcement_reads AS r ON ${readingOf('announcements')}
  WHERE ${currentRecipientOf('announcements')}
) END`;

type ReaderRow = { id: string; name: string | null; email: string | null; readAt: string | null };

export async function announcementReaders(
  tx: DatabaseTransaction,
  organizationId: string,
  announcementId: string,
  { limit, offset }: Pagination,
) {
  const [tracked] = await tx.select({ id: announcements.id }).from(announcements).where(and(
    eq(announcements.organizationId, organizationId),
    eq(announcements.id, announcementId),
    eq(announcements.readsTracked, true),
  ));
  if (!tracked) throw new CustomerDomainError('NOT_FOUND');
  const rows = await tx.execute<ReaderRow>(sql`
    SELECT m.id, m.display_name AS name, m.contact_email AS email, to_jsonb(r.read_at) AS "readAt"
    FROM app.announcements AS a
    JOIN app.staff_memberships AS m ON ${currentRecipientOf('a')}
    LEFT JOIN app.announcement_reads AS r ON ${readingOf('a')}
    WHERE a.organization_id = ${organizationId} AND a.id = ${announcementId}
    ORDER BY r.read_at NULLS FIRST, lower(COALESCE(m.display_name, m.contact_email)), m.id
    LIMIT ${limit + 1} OFFSET ${offset}
  `);
  return {
    items: rows.slice(0, limit).map(({ id, name, email, readAt }) => ({
      id, name, email, readAt: readAt === null ? null : new Date(readAt).toISOString(),
    })),
    limit,
    offset,
    hasMore: rows.length > limit,
  };
}
