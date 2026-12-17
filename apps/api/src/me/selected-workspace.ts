import { AsyncLocalStorage } from 'node:async_hooks';
import {
  Injectable,
  Optional,
  SetMetadata,
  type CallHandler,
  type ExecutionContext,
  type NestInterceptor,
} from '@nestjs/common';
import { sql } from 'drizzle-orm';
import type { Request, Response } from 'express';
import { Observable, map } from 'rxjs';

import {
  announcementSummaryProjection,
  workspaceAnnouncementSummary,
  type AnnouncementSummary,
} from '../announcements/announcement-summary.js';
import type { AuthenticatedUser } from '../auth/auth-user.js';
import { RbacRolloutState } from '../authorization/rbac-rollout.js';
import type { DatabaseTransaction } from '../database/database.service.js';
import { runWithReadCompletion } from '../database/read-completion.js';
import { platformAdminEligibility } from '../platform-admin/platform-admin.service.js';
import { runObservedDatabaseTransaction } from '../telemetry/telemetry.database.js';
import type { ContextOrganization, MeContextResponse } from './me-context.types.js';
import {
  contextOrganizations,
  contextUser,
  membershipProjection,
  visibleMembershipCount,
  type ContextRow,
} from './me.service.js';

const WORKSPACE_PROJECTION_HEADER = 'x-gymtrack-workspace';
const WORKSPACE_PROJECTION_SELECTED = 'selected';
const STREAM_WORKSPACE_PROJECTION = Symbol('stream_workspace_projection');

export const StreamWorkspaceProjection = () => SetMetadata(STREAM_WORKSPACE_PROJECTION, true);

export type SelectedWorkspace = {
  user: MeContextResponse['user'];
  organization: ContextOrganization;
  organizationCount: number;
  platformAdmin: boolean;
  announcementSummary: AnnouncementSummary | null;
};

type WorkspaceCapture = {
  user: AuthenticatedUser;
  rollout: RbacRolloutState;
  organizationId?: string;
  verifiedIn?: DatabaseTransaction;
  loading?: boolean;
  workspace?: SelectedWorkspace;
  rejected?: boolean;
};

const captures = new AsyncLocalStorage<WorkspaceCapture>();

export function noteSelectedWorkspace(
  tx: DatabaseTransaction,
  authUserId: string,
  organizationId: string,
): void {
  const capture = captures.getStore();
  if (!capture || capture.rejected || capture.user.id !== authUserId) return;
  if (capture.organizationId !== undefined) {
    if (capture.organizationId !== organizationId) capture.rejected = true;
    return;
  }
  capture.organizationId = organizationId;
  capture.verifiedIn = tx;
}

async function completeSelectedWorkspace(capture: WorkspaceCapture, tx: DatabaseTransaction): Promise<void> {
  if (capture.rejected || capture.loading || capture.verifiedIn !== tx || capture.organizationId === undefined) return;
  capture.loading = true;
  const workspace = await loadSelectedWorkspace(tx, capture.user, capture.organizationId, capture.rollout);
  if (workspace) capture.workspace = workspace;
  else capture.rejected = true;
}

export async function loadSelectedWorkspace(
  tx: DatabaseTransaction,
  user: AuthenticatedUser,
  organizationId: string,
  rollout: RbacRolloutState,
): Promise<SelectedWorkspace | null> {
  const [row] = await runObservedDatabaseTransaction('selected_workspace', () =>
    tx.execute<Pick<ContextRow, 'platformAdmin' | 'memberships'> & { organizationCount: number; announcementSummary: unknown }>(sql`
      SELECT ${platformAdminEligibility(user.id)} AS "platformAdmin",
        ${visibleMembershipCount(user.id, rollout)} AS "organizationCount",
        ${membershipProjection(user.id, rollout, organizationId)} AS memberships,
        ${announcementSummaryProjection(user.id, organizationId)} AS "announcementSummary"
    `),
  );
  const [organization] = row ? contextOrganizations(row.memberships, rollout) : [];
  if (!row || !organization || organization.id !== organizationId) return null;
  return {
    user: contextUser(user),
    organization,
    organizationCount: Math.max(1, Number(row.organizationCount) || 1),
    platformAdmin: row.platformAdmin === true,
    announcementSummary: workspaceAnnouncementSummary(row.announcementSummary),
  };
}

@Injectable()
export class SelectedWorkspaceInterceptor implements NestInterceptor {
  constructor(@Optional() private readonly rollout?: RbacRolloutState) {}

  intercept(context: ExecutionContext, next: CallHandler): Observable<unknown> {
    const http = context.switchToHttp();
    const request = http.getRequest<Request & { user?: AuthenticatedUser }>();
    if (
      request.method !== 'GET' ||
      request.headers[WORKSPACE_PROJECTION_HEADER] !== WORKSPACE_PROJECTION_SELECTED ||
      !request.user ||
      !this.rollout ||
      Reflect.getMetadata(STREAM_WORKSPACE_PROJECTION, context.getHandler()) === true
    ) return next.handle();

    const response = http.getResponse<Response>();
    response.vary(WORKSPACE_PROJECTION_HEADER);
    const capture: WorkspaceCapture = { user: request.user, rollout: this.rollout };
    return new Observable((subscriber) => captures.run(capture, () => runWithReadCompletion(
      (tx) => completeSelectedWorkspace(capture, tx),
      () => next.handle().pipe(map((data: unknown) => {
        if (data === undefined || capture.rejected || !capture.workspace || response.headersSent) return data;
        response.setHeader(WORKSPACE_PROJECTION_HEADER, WORKSPACE_PROJECTION_SELECTED);
        return { data, workspace: capture.workspace };
      })).subscribe(subscriber),
    )));
  }
}
