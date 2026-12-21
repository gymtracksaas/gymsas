import { Injectable } from '@nestjs/common';
import { auditEvents } from '../database/schema/audit-events.schema.js';
import type { DatabaseTransaction } from '../database/database.service.js';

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
    | 'credential_gate';
  resourceId: string;
  metadata?: Record<string, unknown>;
};

@Injectable()
export class AdminAuditService {
  async record(tx: DatabaseTransaction, event: AdminAuditInput): Promise<void> {
    await tx.insert(auditEvents).values({
      actorAuthUserId: event.actorAuthUserId,
      eventType: event.eventType,
      organizationId: event.organizationId ?? null,
      resourceType: event.resourceType,
      resourceId: event.resourceId,
      metadata: event.metadata ?? {},
    });
  }
}
