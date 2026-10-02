import { Injectable } from '@nestjs/common';
import { auditEvents } from '../database/schema/audit-events.schema.js';
import type { DatabaseTransaction } from '../database/database.service.js';

export type AdminAuditInput = {
  actorAuthUserId: string;
  eventType: string;
  organizationId: string;
  resourceType:
    'organization' | 'site' | 'staff_invitation' | 'staff_membership';
  resourceId: string;
  metadata?: Record<string, unknown>;
};

@Injectable()
export class AdminAuditService {
  async record(tx: DatabaseTransaction, event: AdminAuditInput): Promise<void> {
    await tx.insert(auditEvents).values({
      actorAuthUserId: event.actorAuthUserId,
      eventType: event.eventType,
      organizationId: event.organizationId,
      resourceType: event.resourceType,
      resourceId: event.resourceId,
      metadata: event.metadata ?? {},
    });
  }
}
