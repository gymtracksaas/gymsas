import { sql } from 'drizzle-orm';

export type ImportantAnnouncement = {
  id: string;
  title: string;
  body: string;
  publishedAt: string;
  priority: 'important';
};

export type AnnouncementSummary = {
  total: number;
  importantAnnouncement: ImportantAnnouncement | null;
  refreshAfterMs?: number;
};

export function announcementSummary(row?: { total: number; delay: number | null; importantAnnouncement: ImportantAnnouncement | null }): AnnouncementSummary {
  return {
    total: row?.total ?? 0,
    importantAnnouncement: row?.importantAnnouncement ?? null,
    ...(row?.delay == null ? {} : { refreshAfterMs: Math.max(1, Math.ceil(row.delay)) }),
  };
}

export function membershipAnnouncementSummary() {
  return sql`CASE WHEN o.status = 'active' THEN (
      SELECT jsonb_build_object(
        'total', count(*),
        'delay', extract(epoch from (min(a.expires_at) - now())) * 1000,
        'importantAnnouncement', (array_agg(jsonb_build_object(
          'id', a.id, 'title', a.title, 'body', a.body,
          'publishedAt', a.published_at, 'priority', a.priority
        ) ORDER BY a.published_at DESC, a.id DESC) FILTER (WHERE a.priority = 'important'))[1]
      )
      FROM app.announcements AS a
      WHERE a.organization_id = m.organization_id
        AND a.withdrawn_at IS NULL
        AND a.published_at <= now()
        AND (a.expires_at IS NULL OR a.expires_at > now())
        AND (NOT a.targeted_roles OR EXISTS (
          SELECT 1 FROM app.announcement_roles ar
          WHERE ar.organization_id = a.organization_id AND ar.announcement_id = a.id
            AND ((ar.role IS NOT NULL AND ar.role = m.role)
              OR (ar.custom_role_id IS NOT NULL AND ar.custom_role_id = m.custom_role_id))
        ))
        AND (NOT a.targeted OR a.created_by <> m.id OR m.role <> 'owner')
        AND (m.role = 'owner' OR NOT a.targeted OR EXISTS (
          SELECT 1 FROM app.announcement_sites AS s
          JOIN app.site_assignments AS sa
            ON sa.organization_id = s.organization_id AND sa.site_id = s.site_id
          WHERE s.organization_id = a.organization_id AND s.announcement_id = a.id
            AND sa.staff_membership_id = m.id AND sa.revoked_at IS NULL
        ))
    ) END`;
}

export function announcementSummaryProjection(authUserId: string, organizationId: string) {
  return sql`(
    SELECT ${membershipAnnouncementSummary()}
    FROM app.staff_memberships AS m
    JOIN app.organizations AS o ON o.id = m.organization_id
    WHERE m.auth_user_id = ${authUserId} AND m.organization_id = ${organizationId}
      AND m.revoked_at IS NULL
  )`;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function importantAnnouncement(value: unknown): ImportantAnnouncement | null {
  if (!isRecord(value)) return null;
  const { id, title, body, publishedAt, priority } = value;
  if (typeof id !== 'string' || typeof title !== 'string' || typeof body !== 'string'
    || typeof publishedAt !== 'string' || priority !== 'important') return null;
  return { id, title, body, publishedAt, priority };
}

export function workspaceAnnouncementSummary(value: unknown): AnnouncementSummary | null {
  if (!isRecord(value)) return null;
  const row = value;
  const total = Number(row['total']);
  const delay = row['delay'] === null || row['delay'] === undefined ? null : Number(row['delay']);
  return announcementSummary({
    total: Number.isSafeInteger(total) && total >= 0 ? total : 0,
    delay: delay !== null && Number.isFinite(delay) ? delay : null,
    importantAnnouncement: importantAnnouncement(row['importantAnnouncement']),
  });
}
