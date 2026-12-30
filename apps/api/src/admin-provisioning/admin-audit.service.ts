import { Injectable } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { sql, type SQL } from 'drizzle-orm';
import { auditEvents } from '../database/schema/audit-events.schema.js';
import type { DatabaseTransaction } from '../database/database.service.js';
import type { HistoryChange } from './history-changes.js';

export const historyCategories = [
  'member',
  'membership',
  'payment',
  'staff',
  'role',
  'plan',
  'site',
  'settings',
] as const;
export type HistoryCategory = (typeof historyCategories)[number];

export type HistoryDetails = {
  category: HistoryCategory;
  siteId?: string | null;
} & (
  | { memberId?: string; personal?: undefined }
  | { memberId: string; personal: Record<string, HistoryChange | string> }
);

export type AdminAuditInput = {
  actorAuthUserId: string;
  eventType: string;
  organizationId?: string | null;
  resourceType:
    | 'announcement'
    | 'organization'
    | 'site'
    | 'staff_invitation'
    | 'staff_membership'
    | 'staff_provisioning_operation'
    | 'staff_role'
    | 'demo_request'
    | 'provisioning_operation'
    | 'credential_delivery'
    | 'credential_gate'
    | 'member'
    | 'membership'
    | 'payment'
    | 'membership_plan'
    | 'offer'
    | 'fee'
    | 'cash_settings'
    | 'message_texts'
    | 'gymtrack_plan'
    | 'gym_subscription'
    | 'member_import';
  resourceId: string;
  metadata?: Record<string, unknown>;
  history?: HistoryDetails;
};

type HistoryEvent = Omit<AdminAuditInput, 'organizationId' | 'resourceType' | 'history'> & {
  organizationId: string;
  resourceType: string;
  history: HistoryDetails;
};

export function historyWrites(event: HistoryEvent): SQL[] {
  const { category, siteId, memberId, personal } = event.history;
  const eventId = randomUUID();
  const fields = Object.keys(personal ?? {});
  const metadata = fields.length > 0 ? { ...event.metadata, fields } : event.metadata ?? {};
  const line = sql`
    INSERT INTO private.audit_events (
      id, actor_auth_user_id, event_type, organization_id, resource_type, resource_id,
      metadata, history_category, site_id, member_id
    ) VALUES (
      ${eventId}, ${event.actorAuthUserId}, ${event.eventType}, ${event.organizationId},
      ${event.resourceType}, ${event.resourceId}, ${JSON.stringify(metadata)}::jsonb,
      ${category}, ${siteId ?? null}, ${memberId ?? null}
    )`;
  if (fields.length === 0) return [line];
  return [line, sql`
    INSERT INTO private.audit_event_personal_values (event_id, organization_id, member_id, personal_values)
    VALUES (${eventId}, ${event.organizationId}, ${memberId}, ${JSON.stringify(personal)}::jsonb)`];
}

export function singleStatement(writes: readonly SQL[]): SQL {
  const last = writes.at(-1);
  if (!last) throw new Error('A statement needs at least one write');
  if (writes.length === 1) return last;
  const earlier = writes.slice(0, -1).map((write, index) =>
    sql`${sql.identifier(`write_${index}`)} AS (${write})`,
  );
  return sql`WITH ${sql.join(earlier, sql`, `)} ${last}`;
}

export async function recordAuditEvent(tx: DatabaseTransaction, event: AdminAuditInput): Promise<void> {
  const { history, organizationId } = event;
  if (history) {
    if (!organizationId) throw new Error('A gym history line needs its organization');
    await tx.execute(singleStatement(historyWrites({ ...event, organizationId, history })));
    return;
  }
  await tx.insert(auditEvents).values({
    actorAuthUserId: event.actorAuthUserId,
    eventType: event.eventType,
    organizationId: organizationId ?? null,
    resourceType: event.resourceType,
    resourceId: event.resourceId,
    metadata: event.metadata ?? {},
  });
}

@Injectable()
export class AdminAuditService {
  async record(tx: DatabaseTransaction, event: AdminAuditInput): Promise<void> {
    await recordAuditEvent(tx, event);
  }
}
