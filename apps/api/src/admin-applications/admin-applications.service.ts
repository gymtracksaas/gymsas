import {
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { and, desc, eq, sql } from 'drizzle-orm';

import { DatabaseService } from '../database/database.service.js';
import { demoRequests } from '../database/schema/demo-requests.schema.js';
import { PlatformAdminService } from '../platform-admin/platform-admin.service.js';
import { AdminAuditService } from '../admin-provisioning/admin-audit.service.js';
import { CredentialGateService } from '../auth/credential-gate.service.js';
import type { AuthenticatedUser } from '../auth/auth-user.js';
import { adminApplicationPagination, adminApplicationStatusFilter } from './admin-applications.validation.js';
import type { AdminApplicationStatus } from './admin-applications.validation.js';

/**
 * The explicit projection of an application.
 *
 * The receipt columns of private.demo_requests (`idempotency_key_hash` and
 * `request_fingerprint`) are technical and are never part of an Admin answer:
 * the response names every field it exposes, so a technical column cannot
 * reach the browser by accident.
 */
const applicationProjection = {
  id: demoRequests.id,
  fullName: demoRequests.fullName,
  email: demoRequests.email,
  phone: demoRequests.phone,
  gymName: demoRequests.gymName,
  status: demoRequests.status,
  decisionVersion: demoRequests.decisionVersion,
  submittedAt: demoRequests.submittedAt,
  updatedAt: demoRequests.updatedAt,
  decidedAt: demoRequests.decidedAt,
  decidedByAuthUserId: demoRequests.decidedByAuthUserId,
};

export interface AdminApplication {
  readonly id: string;
  readonly fullName: string;
  readonly email: string;
  readonly phone: string;
  readonly gymName: string;
  readonly status: AdminApplicationStatus;
  readonly decisionVersion: number;
  readonly submittedAt: Date;
  readonly updatedAt: Date;
  readonly decidedAt: Date | null;
  readonly decidedByAuthUserId: string | null;
}

export interface AdminApplicationList {
  readonly applications: readonly AdminApplication[];
  readonly total: number;
}

/** The stored status is server-owned; an unknown value is never rendered. */
function applicationStatus(value: string): AdminApplicationStatus {
  if (value === 'pending' || value === 'rejected' || value === 'approved') {
    return value;
  }
  throw new Error(`Unexpected application status: ${value}`);
}

function toApplication(row: {
  id: string;
  fullName: string;
  email: string;
  phone: string;
  gymName: string;
  status: string;
  decisionVersion: number;
  submittedAt: Date;
  updatedAt: Date;
  decidedAt: Date | null;
  decidedByAuthUserId: string | null;
}): AdminApplication {
  return { ...row, status: applicationStatus(row.status) };
}

@Injectable()
export class AdminApplicationsService {
  constructor(
    private readonly database: DatabaseService,
    private readonly platformAdmins: PlatformAdminService,
    private readonly audit: AdminAuditService,
    private readonly credentialGate: CredentialGateService,
  ) {}

  /**
   * The review queue.
   *
   * The order is deterministic: newest submission first, with the primary key
   * as the tie-breaker, so two pages of the same queue can never show the same
   * row twice or hide one. The total count is read from the same transaction
   * and the same filter, so the browser can show the real number of rows.
   */
  async list(
    user: AuthenticatedUser,
    query: { status?: unknown; limit?: unknown; offset?: unknown },
  ): Promise<AdminApplicationList> {
    return this.credentialGate.withAllowedIdentityRead(user, async (tx) => {
      if (!(await this.platformAdmins.isEligible(tx, user.id))) {
        throw new ForbiddenException('Platform Admin access required');
      }
      const status = adminApplicationStatusFilter(query.status);
      const { limit, offset } = adminApplicationPagination(query);
      if (!(await this.platformAdmins.isEligible(tx, user.id))) {
        throw new ForbiddenException('Platform Admin access required');
      }
      const conditions =
        status === 'all' ? undefined : eq(demoRequests.status, status);
      const rows = await tx
        .select({ application: applicationProjection, total: sql<number>`count(*) over ()::int` })
        .from(demoRequests)
        .where(conditions)
        .orderBy(desc(demoRequests.submittedAt), desc(demoRequests.id))
        .limit(limit)
        .offset(offset);
      let total = rows[0]?.total ?? 0;
      if (!rows.length && offset > 0) {
        const [count] = await tx.select({ count: sql<number>`count(*)::int` }).from(demoRequests).where(conditions);
        total = count.count;
      }
      await this.credentialGate.assertAllowedInTransaction(tx, user);
      return {
        applications: rows.map(({ application }) => toApplication(application)),
        total: Number(total),
      };
    });
  }

  async get(authUserId: string, id: string): Promise<AdminApplication> {
    return this.database.withIdentity(authUserId, async (tx) => {
      if (!(await this.platformAdmins.isEligible(tx, authUserId))) {
        throw new ForbiddenException('Platform Admin access required');
      }
      const [row] = await tx
        .select(applicationProjection)
        .from(demoRequests)
        .where(eq(demoRequests.id, id));
      if (!row) throw new NotFoundException('Application not found');
      return toApplication(row);
    });
  }

  /**
   * Reject one pending application.
   *
   * The decision is a single conditional update: only a pending application at
   * the caller's expected version is decided, so exactly one of two racing
   * Admins wins and the loser sees a conflict. The decision and its audit
   * event are written in one transaction, so a failed audit rolls the decision
   * back and a second Admin can never produce a second audit event for the
   * same transition.
   */
  async reject(
    authUserId: string,
    id: string,
    expectedDecisionVersion: number,
  ): Promise<AdminApplication> {
    return this.database.withIdentityWrite(authUserId, async (tx) => {
      // Eligibility is re-read inside the write transaction: a revoked Admin
      // must not decide anything even with an unchanged token.
      if (!(await this.platformAdmins.isEligible(tx, authUserId))) {
        throw new ForbiddenException('Platform Admin access required');
      }

      const [updated] = await tx
        .update(demoRequests)
        .set({
          status: 'rejected',
          decisionVersion: expectedDecisionVersion + 1,
          decidedAt: new Date(),
          decidedByAuthUserId: authUserId,
          updatedAt: new Date(),
        })
        .where(
          and(
            eq(demoRequests.id, id),
            eq(demoRequests.status, 'pending'),
            eq(demoRequests.decisionVersion, expectedDecisionVersion),
          ),
        )
        .returning(applicationProjection);

      if (!updated) {
        const [current] = await tx
          .select(applicationProjection)
          .from(demoRequests)
          .where(eq(demoRequests.id, id));
        if (!current) throw new NotFoundException('Application not found');
        if (current.status !== 'pending') {
          throw new ConflictException('Application is no longer pending');
        }
        throw new ConflictException('Stale application decision version');
      }

      await this.audit.record(tx, {
        actorAuthUserId: authUserId,
        eventType: 'demo_request.rejected',
        organizationId: null,
        resourceType: 'demo_request',
        resourceId: id,
        metadata: {
          previousDecisionVersion: expectedDecisionVersion,
          decisionVersion: updated.decisionVersion,
        },
      });

      return toApplication(updated);
    });
  }
}
