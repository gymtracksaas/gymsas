import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { and, desc, eq } from 'drizzle-orm';

import { DatabaseService } from '../database/database.service.js';
import { demoRequests } from '../database/schema/demo-requests.schema.js';
import { PlatformAdminService } from '../platform-admin/platform-admin.service.js';
import { AdminAuditService } from '../admin-provisioning/admin-audit.service.js';

function validateUuid(value: string) {
  if (
    !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(
      value,
    )
  )
    throw new BadRequestException('Invalid identifier');
}

@Injectable()
export class AdminApplicationsService {
  constructor(
    private readonly database: DatabaseService,
    private readonly platformAdmins: PlatformAdminService,
    private readonly audit: AdminAuditService,
  ) {}

  async list(
    authUserId: string,
    status: string,
    limit: number,
    offset: number,
  ) {
    return this.database.withIdentity(authUserId, async (tx) => {
      if (!(await this.platformAdmins.isEligible(tx, authUserId))) {
        throw new ForbiddenException('Platform Admin access required');
      }
      const conditions =
        status === 'all' ? undefined : eq(demoRequests.status, status);
      return tx
        .select()
        .from(demoRequests)
        .where(conditions)
        .orderBy(desc(demoRequests.submittedAt))
        .limit(limit)
        .offset(offset);
    });
  }

  async get(authUserId: string, id: string) {
    validateUuid(id);
    return this.database.withIdentity(authUserId, async (tx) => {
      if (!(await this.platformAdmins.isEligible(tx, authUserId))) {
        throw new ForbiddenException('Platform Admin access required');
      }
      const [row] = await tx
        .select()
        .from(demoRequests)
        .where(eq(demoRequests.id, id));
      if (!row) throw new NotFoundException('Application not found');
      return row;
    });
  }

  async reject(
    authUserId: string,
    id: string,
    expectedDecisionVersion?: number,
  ) {
    validateUuid(id);
    return this.database.withIdentityWrite(authUserId, async (tx) => {
      if (!(await this.platformAdmins.isEligible(tx, authUserId))) {
        throw new ForbiddenException('Platform Admin access required');
      }

      const [current] = await tx
        .select()
        .from(demoRequests)
        .where(eq(demoRequests.id, id));
      if (!current) throw new NotFoundException('Application not found');

      if (current.status === 'rejected') {
        return current;
      }
      if (current.status === 'approved') {
        throw new ConflictException('Application already approved');
      }
      if (current.status !== 'pending') {
        throw new ConflictException('Application is not pending');
      }
      if (
        expectedDecisionVersion !== undefined &&
        current.decisionVersion !== expectedDecisionVersion
      ) {
        throw new ConflictException('Stale application decision');
      }

      const [updated] = await tx
        .update(demoRequests)
        .set({
          status: 'rejected',
          decisionVersion: current.decisionVersion + 1,
          decidedAt: new Date(),
          decidedByAuthUserId: authUserId,
          updatedAt: new Date(),
        })
        .where(
          and(
            eq(demoRequests.id, id),
            eq(demoRequests.status, 'pending'),
            eq(demoRequests.decisionVersion, current.decisionVersion),
          ),
        )
        .returning();

      if (!updated) {
        const [latest] = await tx
          .select()
          .from(demoRequests)
          .where(eq(demoRequests.id, id));
        if (latest?.status === 'rejected') return latest;
        throw new ConflictException('Application decision conflict');
      }

      await this.audit.record(tx, {
        actorAuthUserId: authUserId,
        eventType: 'demo_request.rejected',
        organizationId: null,
        resourceType: 'demo_request',
        resourceId: id,
        metadata: {
          previousDecisionVersion: current.decisionVersion,
          decisionVersion: updated.decisionVersion,
        },
      });

      return updated;
    });
  }
}
