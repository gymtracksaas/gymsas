import { sql } from 'drizzle-orm';
import { unreadStaffNotifications } from '../notifications/notification-items.js';
import { receivesAnnouncement, storedAudience } from './announcement-audience.js';

export type ImportantAnnouncement = {
  id: string;
  title: string;
  body: string;
  publishedAt: string;
  priority: 'important';
  read: boolean | null;
};

export type AnnouncementSummary = {
  total: number;
  unread: number;
  unreadNotifications: number;
  importantAnnouncement: ImportantAnnouncement | null;
  refreshAfterMs?: number;
  cashShiftReminders?: CashShiftReminder[];
};

export type CashShiftReminder = {id:string;siteId:string;site:string;end:string;zone:string};

export function withCashShiftReminders(summary:AnnouncementSummary,value:unknown):AnnouncementSummary {
  if(!isRecord(value))return summary;
  const items=Array.isArray(value.items)?value.items.filter((item):item is CashShiftReminder=>isRecord(item)&&[item.id,item.siteId,item.site,item.end,item.zone].every(v=>typeof v==='string')):[];
  const delay=value.delay==null?null:Number(value.delay);
  return {...summary,...(items.length?{cashShiftReminders:items.filter(i=>Number.isFinite(Date.parse(i.end))).map(i=>({...i,end:new Date(i.end).toISOString()}))}:{}),...(delay!==null&&Number.isFinite(delay)?{refreshAfterMs:Math.max(1,Math.ceil(Math.min(delay,summary.refreshAfterMs??Infinity)))}:{})};
}

type SummaryRow = { total: number; unread: number; delay: number | null; importantAnnouncement: ImportantAnnouncement | null };

export function announcementSummary(row?: SummaryRow, unreadNotifications = 0): AnnouncementSummary {
  return {
    total: row?.total ?? 0,
    unread: row?.unread ?? 0,
    unreadNotifications,
    importantAnnouncement: row?.importantAnnouncement ?? null,
    ...(row?.delay == null ? {} : { refreshAfterMs: Math.max(1, Math.ceil(row.delay)) }),
  };
}

export function membershipAnnouncementSummary() {
  return sql`CASE WHEN o.status IN ('active', 'suspended') THEN (
      SELECT jsonb_build_object(
        'total', count(*),
        'unread', count(*) FILTER (WHERE a.reads_tracked AND own.announcement_id IS NULL),
        'unreadNotifications', ${unreadStaffNotifications},
        'delay', extract(epoch from (min(a.expires_at) - now())) * 1000,
        'importantAnnouncement', (array_agg(jsonb_build_object(
          'id', a.id, 'title', a.title, 'body', a.body,
          'publishedAt', a.published_at, 'priority', a.priority,
          'read', CASE WHEN a.reads_tracked THEN own.announcement_id IS NOT NULL END
        ) ORDER BY a.published_at DESC, a.id DESC) FILTER (WHERE a.priority = 'important'))[1]
      )
      FROM app.announcements AS a
      LEFT JOIN app.announcement_reads AS own ON own.organization_id = m.organization_id
        AND own.staff_membership_id = m.id AND own.announcement_id = a.id
      WHERE a.organization_id = m.organization_id
        AND o.status = 'active'
        AND a.withdrawn_at IS NULL
        AND a.published_at <= now()
        AND (a.expires_at IS NULL OR a.expires_at > now())
        AND (m.role = 'owner' OR ${receivesAnnouncement(storedAudience('a'))})
    ) || jsonb_build_object('cashShiftReminders',private.cash_shift_reminders(m.organization_id)) END`;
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
  const { id, title, body, publishedAt, priority, read } = value;
  if (typeof id !== 'string' || typeof title !== 'string' || typeof body !== 'string'
    || typeof publishedAt !== 'string' || priority !== 'important') return null;
  return { id, title, body, publishedAt, priority, read: typeof read === 'boolean' ? read : null };
}

function countOf(value: unknown): number {
  const count = Number(value);
  return Number.isSafeInteger(count) && count >= 0 ? count : 0;
}

export function workspaceAnnouncementSummary(value: unknown): AnnouncementSummary | null {
  if (!isRecord(value)) return null;
  const row = value;
  const delay = row['delay'] === null || row['delay'] === undefined ? null : Number(row['delay']);
  return withCashShiftReminders(announcementSummary({
    total: countOf(row['total']),
    unread: countOf(row['unread']),
    delay: delay !== null && Number.isFinite(delay) ? delay : null,
    importantAnnouncement: importantAnnouncement(row['importantAnnouncement']),
  }, countOf(row['unreadNotifications'])),row['cashShiftReminders']);
}
