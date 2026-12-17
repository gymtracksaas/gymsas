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

export function announcementSummaryProjection(authUserId: string, organizationId: string) {
  return sql`(
    SELECT CASE WHEN m.id IS NULL THEN NULL ELSE (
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
        AND (m.role = 'owner' OR NOT a.targeted OR EXISTS (
          SELECT 1 FROM app.announcement_sites AS s
          JOIN app.site_assignments AS sa
            ON sa.organization_id = s.organization_id AND sa.site_id = s.site_id
          WHERE s.organization_id = a.organization_id AND s.announcement_id = a.id
            AND sa.staff_membership_id = m.id AND sa.revoked_at IS NULL
        ))
    ) END
    FROM (SELECT 1) AS anchor
    LEFT JOIN (
      SELECT sm.id, sm.organization_id, sm.role
      FROM app.staff_memberships AS sm
      JOIN app.organizations AS o ON o.id = sm.organization_id
      WHERE sm.auth_user_id = ${authUserId} AND sm.organization_id = ${organizationId}
        AND sm.revoked_at IS NULL AND sm.custom_role_id IS NULL
        AND sm.role IN ('owner', 'manager') AND o.status = 'active'
    ) AS m ON true
  )`;
}

function importantAnnouncement(value: unknown): ImportantAnnouncement | null {
  if (value === null || typeof value !== 'object') return null;
  const { id, title, body, publishedAt, priority } = value as Record<string, unknown>;
  if (typeof id !== 'string' || typeof title !== 'string' || typeof body !== 'string'
    || typeof publishedAt !== 'string' || priority !== 'important') return null;
  return { id, title, body, publishedAt, priority };
}

export function workspaceAnnouncementSummary(value: unknown): AnnouncementSummary | null {
  if (value === null || typeof value !== 'object') return null;
  const row = value as Record<string, unknown>;
  const total = Number(row['total']);
  const delay = row['delay'] === null || row['delay'] === undefined ? null : Number(row['delay']);
  return announcementSummary({
    total: Number.isSafeInteger(total) && total >= 0 ? total : 0,
    delay: delay !== null && Number.isFinite(delay) ? delay : null,
    importantAnnouncement: importantAnnouncement(row['importantAnnouncement']),
  });
}
