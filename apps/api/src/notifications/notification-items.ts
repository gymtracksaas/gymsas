import { sql, type SQL } from 'drizzle-orm';
import { CustomerDomainError, invalidRequest } from '../customer-domain/errors/customer-domain.error.js';
import type { CustomerScope } from '../customer-domain/scope/customer-scope.js';
import type { DatabaseTransaction } from '../database/database.service.js';

const LISTED_NOTIFICATIONS = 20;

type NotificationEvent = {
  eventKey: string;
  message: string;
  link: string;
};

export type StaffNotificationEvent = NotificationEvent & {
  organizationId: string;
  recipients: 'owners' | readonly string[];
  siteId?: string;
};

export type NotificationPage = {
  unread: number;
  hasMore: boolean;
  asOf: string;
  cashShiftReminders?:unknown;
  items: { id: string; message: string; link: string; createdAt: string; read: boolean }[];
};

export async function addStaffNotification(tx: DatabaseTransaction, event: StaffNotificationEvent): Promise<number> {
  const { organizationId, recipients, siteId, eventKey, message, link } = event;
  if (recipients.length === 0) return 0;
  const people = recipients === 'owners' ? null : recipients.join(',');
  const [row] = await tx.execute<{ added: number }>(sql`
    SELECT private.add_staff_notification(
      ${organizationId}::uuid, string_to_array(${people}::text, ',')::uuid[], ${siteId ?? null}::uuid, ${eventKey}, ${message}, ${link}
    ) AS added
  `);
  return row?.added ?? 0;
}

export async function addPlatformNotification(tx: DatabaseTransaction, event: NotificationEvent): Promise<number> {
  const [row] = await tx.execute<{ added: number }>(sql`
    SELECT private.add_platform_notification(${event.eventKey}, ${event.message}, ${event.link}) AS added
  `);
  return row?.added ?? 0;
}

const receivedByMembership = sql`n.organization_id = m.organization_id AND n.staff_membership_id = m.id
  AND (n.site_id IS NULL OR m.role = 'owner' OR EXISTS (
    SELECT 1 FROM app.site_assignments AS sa
    WHERE sa.organization_id = m.organization_id AND sa.staff_membership_id = m.id
      AND sa.site_id = n.site_id AND sa.revoked_at IS NULL
  ))`;

export const unreadStaffNotifications = sql`(
  SELECT count(*) FROM app.staff_notifications AS n
  WHERE ${receivedByMembership} AND n.read_at IS NULL
)`;

export function unreadPlatformNotifications(authUserId: string): SQL {
  return sql`(
    SELECT count(*)::int FROM private.platform_notifications AS n
    WHERE n.auth_user_id = ${authUserId} AND n.read_at IS NULL
  )`;
}

type PageRow = Omit<NotificationPage, 'hasMore'> & { total: number };

async function notificationPage(tx: DatabaseTransaction, source: SQL, organizationId?:string): Promise<NotificationPage> {
  const [row] = await tx.execute<PageRow>(sql`
    WITH own AS MATERIALIZED (SELECT n.id, n.message, n.link, n.created_at, n.read_at ${source})
    SELECT to_jsonb(now()) AS "asOf",
      count(*)::int AS total,
      ${organizationId?sql`private.cash_shift_reminders(${organizationId}::uuid)`:sql`NULL::jsonb`} AS "cashShiftReminders",
      count(*) FILTER (WHERE own.read_at IS NULL)::int AS unread,
      COALESCE((
        SELECT jsonb_agg(jsonb_build_object(
          'id', newest.id, 'message', newest.message, 'link', newest.link,
          'createdAt', newest.created_at, 'read', newest.read_at IS NOT NULL
        ) ORDER BY newest.created_at DESC, newest.id DESC)
        FROM (SELECT * FROM own ORDER BY own.created_at DESC, own.id DESC LIMIT ${LISTED_NOTIFICATIONS}) AS newest
      ), '[]'::jsonb) AS items
    FROM own
  `);
  if (!row) throw new Error('Missing notification page');
  return {
    unread: row.unread,
    ...(organizationId&&row.cashShiftReminders&&typeof row.cashShiftReminders==='object'&&('delay' in row.cashShiftReminders&&row.cashShiftReminders.delay!=null||'items' in row.cashShiftReminders&&Array.isArray(row.cashShiftReminders.items)&&row.cashShiftReminders.items.length>0)?{cashShiftReminders:row.cashShiftReminders}:{}),
    hasMore: row.total > LISTED_NOTIFICATIONS,
    asOf: new Date(row.asOf).toISOString(),
    items: row.items.map(({ id, message, link, createdAt, read }) => ({
      id, message, link, createdAt: new Date(createdAt).toISOString(), read,
    })),
  };
}

function membershipIdOf(scope: CustomerScope): string {
  if (!scope.membershipId) throw new CustomerDomainError('FORBIDDEN', 'permission_denied');
  return scope.membershipId;
}

function receivedStaffNotifications(scope: CustomerScope): SQL {
  return sql`FROM app.staff_notifications AS n
    JOIN app.staff_memberships AS m ON ${receivedByMembership}
    WHERE m.organization_id = ${scope.organizationId} AND m.id = ${membershipIdOf(scope)} AND m.revoked_at IS NULL`;
}

export function staffNotificationPage(tx: DatabaseTransaction, scope: CustomerScope): Promise<NotificationPage> {
  return notificationPage(tx, receivedStaffNotifications(scope),scope.organizationId);
}

export function platformNotificationPage(tx: DatabaseTransaction, authUserId: string): Promise<NotificationPage> {
  return notificationPage(tx, sql`FROM private.platform_notifications AS n WHERE n.auth_user_id = ${authUserId}`);
}

export async function readStaffNotification(
  tx: DatabaseTransaction,
  scope: CustomerScope,
  id: string,
): Promise<{ id: string } | undefined> {
  const [row] = await tx.execute<{ id: string }>(sql`
    UPDATE app.staff_notifications AS opened SET read_at = COALESCE(opened.read_at, now())
    WHERE opened.id = ${id} AND opened.id IN (SELECT n.id ${receivedStaffNotifications(scope)} AND n.id = ${id})
    RETURNING opened.id
  `);
  return row && { id: row.id };
}

export async function readStaffNotificationsUntil(
  tx: DatabaseTransaction,
  scope: CustomerScope,
  until: string,
): Promise<void> {
  await tx.execute(sql`
    UPDATE app.staff_notifications AS opened SET read_at = now()
    WHERE opened.organization_id = ${scope.organizationId} AND opened.staff_membership_id = ${membershipIdOf(scope)}
      AND opened.read_at IS NULL AND opened.created_at <= ${until}::timestamptz
      AND opened.id IN (SELECT n.id ${receivedStaffNotifications(scope)})
  `);
}

export async function readPlatformNotification(
  tx: DatabaseTransaction,
  authUserId: string,
  id: string,
): Promise<{ id: string } | undefined> {
  const [row] = await tx.execute<{ id: string }>(sql`
    UPDATE private.platform_notifications AS n SET read_at = COALESCE(n.read_at, now())
    WHERE n.auth_user_id = ${authUserId} AND n.id = ${id}
    RETURNING n.id
  `);
  return row && { id: row.id };
}

export async function readPlatformNotificationsUntil(
  tx: DatabaseTransaction,
  authUserId: string,
  until: string,
): Promise<void> {
  await tx.execute(sql`
    UPDATE private.platform_notifications AS n SET read_at = now()
    WHERE n.auth_user_id = ${authUserId} AND n.read_at IS NULL AND n.created_at <= ${until}::timestamptz
  `);
}

export function shownUntil(value: unknown): string {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(value)) invalidRequest();
  const time = new Date(value);
  if (Number.isNaN(time.getTime()) || time.toISOString() !== value) invalidRequest();
  return value;
}
