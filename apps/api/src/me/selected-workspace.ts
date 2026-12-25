import { AsyncLocalStorage } from 'node:async_hooks';
import { createHash } from 'node:crypto';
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
  ownPhotoVersion,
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
  accessFingerprint: string;
};

const ACCESS_MODEL_VERSION = 1;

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

export function activeWorkspaceCapture(
  authUserId: string,
): { user: AuthenticatedUser; rollout: RbacRolloutState } | undefined {
  const capture = captures.getStore();
  if (!capture || capture.rejected || capture.loading || capture.user.id !== authUserId) return undefined;
  return { user: capture.user, rollout: capture.rollout };
}

export function noteSelectedWorkspaceLoaded(
  tx: DatabaseTransaction,
  authUserId: string,
  organizationId: string,
  workspace: SelectedWorkspace | null,
): void {
  const capture = captures.getStore();
  if (!capture || capture.rejected || capture.user.id !== authUserId) return;
  if (capture.organizationId !== undefined) {
    if (capture.organizationId !== organizationId) capture.rejected = true;
    return;
  }
  capture.organizationId = organizationId;
  capture.verifiedIn = tx;
  capture.loading = true;
  if (workspace) capture.workspace = workspace;
  else capture.rejected = true;
}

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

type SelectedWorkspaceRow = Pick<ContextRow, 'platformAdmin' | 'photoVersion' | 'memberships'> & { organizationCount: number };

export async function loadSelectedWorkspace(
  tx: DatabaseTransaction,
  user: AuthenticatedUser,
  organizationId: string,
  rollout: RbacRolloutState,
  operation: 'selected_workspace' | 'access_check' = 'selected_workspace',
): Promise<SelectedWorkspace | null> {
  const withAnnouncementSummary = operation === 'selected_workspace';
  const [row] = await runObservedDatabaseTransaction(operation, () =>
    tx.execute<SelectedWorkspaceRow>(sql`
      SELECT ${platformAdminEligibility(user.id)} AS "platformAdmin",
        ${ownPhotoVersion(user.id)} AS "photoVersion",
        ${visibleMembershipCount(user.id, rollout)} AS "organizationCount",
        ${membershipProjection(user.id, rollout, organizationId, withAnnouncementSummary)} AS memberships
    `),
  );
  return selectedWorkspaceFromRow(row, user, organizationId, rollout, withAnnouncementSummary);
}

export function selectedWorkspaceFromRow(
  row: SelectedWorkspaceRow | undefined,
  user: AuthenticatedUser,
  organizationId: string,
  rollout: RbacRolloutState,
  withAnnouncementSummary = true,
): SelectedWorkspace | null {
  const [organization] = row ? contextOrganizations(row.memberships, rollout) : [];
  if (!row || !organization || organization.id !== organizationId) return null;
  const organizationCount = Math.max(1, Number(row.organizationCount) || 1);
  const platformAdmin = row.platformAdmin === true;
  return {
    user: contextUser(user, row.photoVersion),
    organization,
    organizationCount,
    platformAdmin,
    announcementSummary: withAnnouncementSummary
      ? workspaceAnnouncementSummary(row.memberships[0]?.announcementSummary ?? null)
      : null,
    accessFingerprint: accessFingerprint(user.id, organization, organizationCount, platformAdmin, rollout),
  };
}

export function accessFingerprint(
  authUserId: string,
  organization: ContextOrganization,
  organizationCount: number,
  platformAdmin: boolean,
  rollout: RbacRolloutState,
): string {
  const projection = JSON.stringify([
    ACCESS_MODEL_VERSION,
    authUserId,
    rollout.enabled(),
    platformAdmin,
    organizationCount,
    organization.id,
    organization.role,
    organization.status,
    organization.customRole?.id ?? null,
    organization.customRole?.permissions ?? [],
    organization.sites.map((site) => site.id).sort((a, b) => (a < b ? -1 : a > b ? 1 : 0)),
    organization.cashPinRequired,
    organization.hasCashPin,
  ]);
  return createHash('sha256').update(projection).digest('base64url');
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
