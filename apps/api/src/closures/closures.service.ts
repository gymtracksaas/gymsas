import { Injectable, Optional } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { and, desc, eq, inArray, sql, type SQL } from 'drizzle-orm';
import { randomUUID } from 'node:crypto';
import { singleStatement } from '../admin-provisioning/admin-audit.service.js';
import type { AuthenticatedUser } from '../auth/auth-user.js';
import { CredentialGateReadException, CredentialGateService } from '../auth/credential-gate.service.js';
import { RbacRolloutState } from '../authorization/rbac-rollout.js';
import { CustomerDomainError } from '../customer-domain/errors/customer-domain.error.js';
import { translateCustomerDatabaseError } from '../customer-domain/errors/database-errors.js';
import {
  assertCustomerPermission,
  deferredInput,
  resolveScope,
  withCustomerRead,
  withCustomerWrite,
  type CustomerScope,
} from '../customer-domain/scope/customer-scope.js';
import { PAGINATION, type Pagination } from '../customer-domain/validation/query.js';
import { uuid } from '../customer-domain/validation/scalars.js';
import { DatabaseService, type DatabaseTransaction, type IdentityReadBudget } from '../database/database.service.js';
import { reserveReadStatement } from '../database/read-budget.js';
import { auditEvents, idempotencyRequests, siteClosures, sites } from '../database/schema/index.js';
import { requeueMembersForAutoArchive } from '../member-auto-archive/requeue.js';
import { recordCommands, replay, type CommandIdentity } from '../payments/idempotency.js';
import { idempotencyKey } from '../payments/validation.js';
import { runObservedDatabaseTransaction } from '../telemetry/telemetry.database.js';
import {
  closureCreateInput,
  closureExtendInput,
  closurePreviewInput,
  closureUndoInput,
} from './closures.validation.js';

type RefusalState = 'denied' | 'inactive' | 'invalid' | 'not_found';

const refusals = {
  denied: 'FORBIDDEN',
  inactive: 'ORGANIZATION_NOT_ACTIVE',
  invalid: 'VALIDATION_ERROR',
  not_found: 'NOT_FOUND',
} as const;

type Refused = { state: RefusalState };

function refused(state: string): state is RefusalState {
  return state === 'denied' || state === 'inactive' || state === 'invalid' || state === 'not_found';
}

function refuse(state: RefusalState): never {
  if (state === 'denied') throw new CustomerDomainError(refusals.denied, 'permission_denied');
  if (state === 'not_found') throw new CustomerDomainError('NOT_FOUND');
  if (state === 'inactive') throw new CustomerDomainError('ORGANIZATION_NOT_ACTIVE');
  throw new CustomerDomainError('VALIDATION_ERROR');
}

export type ClosureListItem = {
  id: string;
  siteId: string;
  siteName: string;
  startsOn: string;
  endsOn: string;
  reason: string;
  closureDays: number;
  createdAt: string;
  activeExtensionCount: number;
  undoneExtensionCount: number;
};

export type ClosureList = {
  items: ClosureListItem[];
  limit: number;
  offset: number;
  hasMore: boolean;
};

export type ClosurePeriodChange = {
  periodId: string;
  before: { startsOn: string; endsOnExclusive: string; dueDate: string };
  after: { startsOn: string; endsOnExclusive: string; dueDate: string };
};

export type ClosureSkipReason =
  | 'successor_site'
  | 'successor_changed'
  | 'already_extended'
  | 'overlap';

export type ClosureCandidate = {
  membershipId: string;
  memberId: string;
  name: string;
  firstName: string;
  phone: string | null;
  memberCode: number;
  currentEndDate: string;
  lostDays: number;
  newEndDate: string;
  movedCount: number;
  movedStartDate: string | null;
  movedEndDate: string | null;
  skipReason: ClosureSkipReason | null;
  alreadyExtended: boolean;
  extensionStatus: 'active' | 'undone' | null;
  extensionId: string | null;
};

export type ClosurePreview = {
  siteId: string;
  siteName: string;
  startsOn: string;
  endsOn: string;
  closureDays: number;
  concernedCount: number;
  limit: number;
  offset: number;
  hasMore: boolean;
  candidates: Array<Pick<ClosureCandidate,
    | 'membershipId' | 'name' | 'memberCode' | 'currentEndDate' | 'lostDays' | 'newEndDate'
    | 'movedCount' | 'movedStartDate' | 'movedEndDate' | 'skipReason'>>;
};

export type ClosureDetail = {
  closure: {
    id: string;
    organizationId: string;
    siteId: string;
    siteName: string;
    startsOn: string;
    endsOn: string;
    reason: string;
    createdAt: string;
    createdByAuthUserId: string;
  };
  closureDays: number;
  concernedCount: number;
  limit: number;
  offset: number;
  hasMore: boolean;
  activeExtensionCount: number;
  undoneExtensionCount: number;
  candidates: ClosureCandidate[];
};

const FIRST_PAGE: Pagination = {
  limit: PAGINATION.defaultLimit,
  offset: PAGINATION.defaultOffset,
};

type ExtensionChange = {
  membershipId: string;
  extensionId: string;
  memberId: string;
  name?: string;
  beforeStartDate: string;
  afterStartDate: string;
  beforeEndDate: string;
  afterEndDate: string;
  lostDays: number;
  periods: ClosurePeriodChange[];
};

export type ClosureExtendSkip = {
  membershipId: string;
  memberId: string;
  name?: string;
  reason: ClosureSkipReason;
};

export type ClosureExtendResult = {
  closureId: string;
  extendedCount: number;
  alreadyExtended: number;
  skippedCount: number;
  extended: ExtensionChange[];
  skipped: ClosureExtendSkip[];
  detail: ClosureDetail;
};

export type ClosureUndoResult = {
  closureId: string;
  restoredCount: number;
  skippedCount: number;
  restored: ExtensionChange[];
  skipped: Array<{
    membershipId: string;
    memberId: string;
    name?: string;
    extensionId: string;
    reason: 'changed' | 'successor_site';
  }>;
  detail: ClosureDetail;
};

function parseFunctionResult<T>(rows: Array<{ result?: T }>): T {
  const result = rows[0]?.result;
  if (!result || typeof result !== 'object') throw new CustomerDomainError('INTERNAL_ERROR');
  return result;
}

async function readDetail(
  tx: DatabaseTransaction,
  organizationId: string,
  closureId: string,
  page: Pagination = FIRST_PAGE,
): Promise<ClosureDetail> {
  const [row] = await tx.execute<{ result: ({ state: string } & ClosureDetail) | Refused }>(sql`
    SELECT private.site_closure_detail(
      ${organizationId}::uuid, ${closureId}::uuid,
      ${page.limit}::integer, ${page.offset}::integer
    ) AS result
  `);
  const result = parseFunctionResult([row]);
  if ('state' in result && refused(result.state)) refuse(result.state);
  if (!('closure' in result)) throw new CustomerDomainError('INTERNAL_ERROR');
  const { state: _state, ...detail } = result;
  return detail;
}

type HistoryRow = {
  id: string;
  actor_auth_user_id: string;
  event_type: string;
  organization_id: string;
  resource_type: string;
  resource_id: string;
  metadata: Record<string, unknown>;
  history_category: string;
  site_id: string;
  member_id: string;
};

function historyBatchSql(rows: readonly HistoryRow[]): SQL | null {
  if (rows.length === 0) return null;
  return sql`
    INSERT INTO private.audit_events (
      id, actor_auth_user_id, event_type, organization_id, resource_type, resource_id,
      metadata, history_category, site_id, member_id
    )
    SELECT
      row.id, row.actor_auth_user_id, row.event_type, row.organization_id,
      row.resource_type, row.resource_id, row.metadata,
      row.history_category, row.site_id, row.member_id
    FROM jsonb_to_recordset(${JSON.stringify(rows)}::jsonb) AS row(
      id uuid, actor_auth_user_id uuid, event_type text, organization_id uuid,
      resource_type text, resource_id uuid, metadata jsonb,
      history_category text, site_id uuid, member_id uuid
    )`;
}

async function recordClosureChange(
  tx: DatabaseTransaction,
  actorAuthUserId: string,
  organizationId: string,
  closureId: string,
  command: CommandIdentity,
  requestHash: string,
  eventType: string | null,
  siteId: string,
  items: readonly ExtensionChange[],
  summary: Record<string, unknown>,
) {
  const request = tx.insert(idempotencyRequests).values({
    organizationId,
    actorAuthUserId,
    operation: command.operation,
    idempotencyKey: command.key,
    requestHash,
    resourceType: 'site_closure',
    resourceId: closureId,
  });
  const audit = tx.insert(auditEvents).values({
    actorAuthUserId,
    eventType: command.operation,
    organizationId,
    resourceType: 'site_closure',
    resourceId: closureId,
    metadata: summary,
  });
  const history = eventType
    ? historyBatchSql(items.map((item) => {
      const extending = eventType === 'closure.membership_extended';
      const startChange = extending
        ? { from: item.beforeStartDate, to: item.afterStartDate }
        : { from: item.afterStartDate, to: item.beforeStartDate };
      const endChange = extending
        ? { from: item.beforeEndDate, to: item.afterEndDate }
        : { from: item.afterEndDate, to: item.beforeEndDate };
      const changes = item.beforeStartDate !== item.afterStartDate
        ? { startDate: startChange, endDate: endChange }
        : { endDate: endChange };
      return {
        id: randomUUID(),
        actor_auth_user_id: actorAuthUserId,
        event_type: eventType,
        organization_id: organizationId,
        resource_type: 'membership',
        resource_id: item.membershipId,
        metadata: {
          membershipId: item.membershipId,
          closureId,
          extensionId: item.extensionId,
          lostDays: item.lostDays,
          periods: item.periods,
          changes,
        },
        history_category: 'membership',
        site_id: siteId,
        member_id: item.memberId,
      };
    }))
    : null;
  await tx.execute(singleStatement([
    request.getSQL(),
    audit.getSQL(),
    ...(history ? [history] : []),
  ]));
}

@Injectable()
export class ClosuresService {
  constructor(
    private readonly database: DatabaseService,
    private readonly credentialGate: CredentialGateService = new CredentialGateService(database),
    private readonly rbacRollout: RbacRolloutState = RbacRolloutState.disabled(),
    @Optional() private readonly config?: ConfigService,
  ) {}

  async previewForRequest(
    user: AuthenticatedUser,
    input: () => { organizationId: string; raw: unknown; page: Pagination },
    budget?: IdentityReadBudget,
  ): Promise<ClosurePreview> {
    const deferred = deferredInput(() => closurePreviewInput(input().raw));
    try {
      return await withCustomerRead(this.database, user, {
        organizationHeader: input().organizationId,
        resource: 'closures',
        permission: 'closures.manage',
        resolveSiteId: () => deferred.value().siteId,
        rbacRollout: this.rbacRollout,
      }, async (tx, scope) => {
        const { siteId, startsOn, endsOn } = deferred.value();
        const { page } = input();
        await reserveReadStatement(tx, budget);
        const [row] = await tx.execute<{ result: ({ state: string } & ClosurePreview) | Refused }>(sql`
          SELECT private.site_closure_preview(
            ${scope.organizationId}::uuid, ${siteId}::uuid, ${startsOn}::date, ${endsOn}::date,
            ${page.limit}::integer, ${page.offset}::integer
          ) AS result
        `);
        const result = parseFunctionResult([row]);
        if ('state' in result && refused(result.state)) refuse(result.state);
        if (result.state !== 'ok' || !('candidates' in result)) throw new CustomerDomainError('INTERNAL_ERROR');
        const { state: _state, ...preview } = result;
        return preview;
      }, deferred.validate, budget);
    } catch (error) {
      if (error instanceof CredentialGateReadException) throw error;
      throw translateCustomerDatabaseError(error);
    }
  }

  async listForRequest(
    user: AuthenticatedUser,
    input: () => { organizationId: string; page: Pagination; siteId?: string },
    budget?: IdentityReadBudget,
  ): Promise<ClosureList> {
    try {
      return await this.credentialGate.withAllowedIdentityRead(user, async (tx) => {
        const { organizationId, page, siteId } = input();
        const scope = await this.scope(tx, user, organizationId);
        assertCustomerPermission(scope, { resource: 'closures', permission: 'closures.manage' }, false, this.rbacRollout);
        await reserveReadStatement(tx, budget);
        const siteFilter = siteId !== undefined
          ? eq(siteClosures.siteId, siteId)
          : scope.role === 'owner'
            ? undefined
            : scope.siteIds.length === 0
              ? sql`false`
              : inArray(siteClosures.siteId, [...scope.siteIds]);
        const rows = await runObservedDatabaseTransaction('site_closures_list', async () => tx
          .select({
            id: siteClosures.id,
            siteId: siteClosures.siteId,
            siteName: sites.name,
            startsOn: siteClosures.startsOn,
            endsOn: siteClosures.endsOn,
            reason: siteClosures.reason,
            createdAt: siteClosures.createdAt,
            activeExtensionCount: sql<number>`(
              SELECT count(*)::integer FROM app.site_closure_extensions e
              WHERE e.organization_id = ${siteClosures.organizationId}
                AND e.closure_id = ${siteClosures.id} AND e.status = 'active'
            )`,
            undoneExtensionCount: sql<number>`(
              SELECT count(*)::integer FROM app.site_closure_extensions e
              WHERE e.organization_id = ${siteClosures.organizationId}
                AND e.closure_id = ${siteClosures.id} AND e.status = 'undone'
            )`,
          })
          .from(siteClosures)
          .innerJoin(sites, and(
            eq(sites.organizationId, siteClosures.organizationId),
            eq(sites.id, siteClosures.siteId),
          ))
          .where(and(eq(siteClosures.organizationId, scope.organizationId), siteFilter))
          .orderBy(desc(siteClosures.createdAt), desc(siteClosures.id))
          .limit(page.limit + 1)
          .offset(page.offset));
        const items = rows.slice(0, page.limit).map((row) => ({
          ...row,
          closureDays: Math.round(
            (Date.parse(`${row.endsOn}T00:00:00.000Z`) - Date.parse(`${row.startsOn}T00:00:00.000Z`)) / 86_400_000,
          ) + 1,
          createdAt: row.createdAt.toISOString(),
        }));
        return { items, limit: page.limit, offset: page.offset, hasMore: rows.length > page.limit };
      }, budget);
    } catch (error) {
      if (error instanceof CredentialGateReadException) throw error;
      throw translateCustomerDatabaseError(error);
    }
  }

  create(
    user: AuthenticatedUser,
    organizationHeader: unknown,
    rawKey: unknown,
    rawBody: unknown,
  ): Promise<ClosureDetail> {
    const deferred = deferredInput(() => ({
      ...closureCreateInput(rawBody),
      key: idempotencyKey(rawKey),
    }));
    return withCustomerWrite(this.database, user, {
      organizationHeader,
      resource: 'closures',
      permission: 'closures.manage',
      resolveSiteId: () => deferred.value().siteId,
      rbacRollout: this.rbacRollout,
    }, async (tx, scope) => {
      const { siteId, startsOn, endsOn, reason, key } = deferred.value();
      const command: CommandIdentity = {
        organizationId: scope.organizationId,
        actorAuthUserId: user.id,
        operation: 'closure.create',
        key,
      };
      const payload = { siteId, startsOn, endsOn, reason };
      const previous = await replay(tx, command, payload);
      if (previous.resourceId !== undefined) {
        return readDetail(tx, scope.organizationId, previous.resourceId);
      }
      const [row] = await tx.execute<{ result: { state: string; closureId?: string } | Refused }>(sql`
        SELECT private.create_site_closure(
          ${scope.organizationId}::uuid, ${siteId}::uuid, ${startsOn}::date,
          ${endsOn}::date, ${reason}::text
        ) AS result
      `);
      const result = parseFunctionResult([row]);
      if (refused(result.state)) refuse(result.state);
      if (result.state !== 'created' || !('closureId' in result) || typeof result.closureId !== 'string') {
        throw new CustomerDomainError('INTERNAL_ERROR');
      }
      await recordCommands(tx, [{
        command,
        hash: previous.hash,
        resourceType: 'site_closure',
        resourceId: result.closureId,
      }]);
      return readDetail(tx, scope.organizationId, result.closureId);
    }, deferred.validate).catch((error: unknown) => {
      throw translateCustomerDatabaseError(error);
    });
  }

  async detailForRequest(
    user: AuthenticatedUser,
    input: () => { organizationId: string; id: string; page: Pagination },
    budget?: IdentityReadBudget,
  ): Promise<ClosureDetail> {
    try {
      return await this.credentialGate.withAllowedIdentityRead(user, async (tx) => {
        const { organizationId, id, page } = input();
        const scope = await this.scope(tx, user, organizationId);
        assertCustomerPermission(scope, { resource: 'closures', permission: 'closures.manage' }, false, this.rbacRollout);
        await reserveReadStatement(tx, budget);
        return readDetail(tx, scope.organizationId, id, page);
      }, budget);
    } catch (error) {
      if (error instanceof CredentialGateReadException) throw error;
      throw translateCustomerDatabaseError(error);
    }
  }

  extend(
    user: AuthenticatedUser,
    organizationHeader: unknown,
    rawId: unknown,
    rawKey: unknown,
    rawBody: unknown,
  ): Promise<ClosureExtendResult> {
    const deferred = deferredInput(() => {
      const body = closureExtendInput(rawBody);
      return {
        closureId: uuid(rawId),
        key: idempotencyKey(rawKey),
        membershipIds: body.membershipIds,
      };
    });
    return withCustomerWrite(this.database, user, {
      organizationHeader,
      resource: 'closures',
      permission: 'closures.manage',
      rbacRollout: this.rbacRollout,
    }, async (tx, scope) => {
      const { closureId, key, membershipIds } = deferred.value();
      const closure = await lockClosure(tx, scope, closureId, this.rbacRollout, true);
      const command: CommandIdentity = {
        organizationId: scope.organizationId,
        actorAuthUserId: user.id,
        operation: 'closure.extend',
        key,
      };
      const payload = { closureId, membershipIds: membershipIds ?? null };
      const previous = await replay(tx, command, payload);
      if (previous.resourceId !== undefined) {
        const detail = await readDetail(tx, scope.organizationId, previous.resourceId);
        return {
          closureId: previous.resourceId,
          extendedCount: 0,
          alreadyExtended: detail.activeExtensionCount,
          skippedCount: 0,
          extended: [],
          skipped: [],
          detail,
        };
      }
      const memberFilter = membershipIds === undefined
        ? null
        : membershipIds.join(',');
      const [row] = await tx.execute<{
        result: {
          state: string;
          closureId?: string;
          extendedCount?: number;
          alreadyExtended?: number;
          skippedCount?: number;
          extended?: ExtensionChange[];
          skipped?: ClosureExtendSkip[];
        } | Refused;
      }>(sql`
        SELECT private.extend_site_closure(
          ${scope.organizationId}::uuid, ${closureId}::uuid,
          CASE WHEN ${memberFilter}::text IS NULL THEN NULL
            ELSE string_to_array(${memberFilter}::text, ',')::uuid[] END
        ) AS result
      `);
      const result = parseFunctionResult([row]);
      if (refused(result.state)) refuse(result.state);
      if (result.state !== 'ok') throw new CustomerDomainError('INTERNAL_ERROR');
      const extended = result.extended ?? [];
      const skipped = result.skipped ?? [];
      await recordClosureChange(
        tx, user.id, scope.organizationId, closureId, command, previous.hash,
        extended.length > 0 ? 'closure.membership_extended' : null,
        closure.siteId, extended,
        {
          closureId,
          extendedCount: result.extendedCount ?? extended.length,
          alreadyExtended: result.alreadyExtended ?? 0,
          skippedCount: result.skippedCount ?? skipped.length,
        },
      );
      const detail = await readDetail(tx, scope.organizationId, closureId);
      return {
        closureId,
        extendedCount: result.extendedCount ?? extended.length,
        alreadyExtended: result.alreadyExtended ?? 0,
        skippedCount: result.skippedCount ?? skipped.length,
        extended,
        skipped,
        detail,
      };
    }, deferred.validate).catch((error: unknown) => {
      throw translateCustomerDatabaseError(error);
    });
  }

  undo(
    user: AuthenticatedUser,
    organizationHeader: unknown,
    rawId: unknown,
    rawKey: unknown,
    rawBody: unknown,
  ): Promise<ClosureUndoResult> {
    const deferred = deferredInput(() => {
      closureUndoInput(rawBody);
      return { closureId: uuid(rawId), key: idempotencyKey(rawKey) };
    });
    return withCustomerWrite(this.database, user, {
      organizationHeader,
      resource: 'closures',
      permission: 'closures.manage',
      rbacRollout: this.rbacRollout,
    }, async (tx, scope) => {
      const { closureId, key } = deferred.value();
      const closure = await lockClosure(tx, scope, closureId, this.rbacRollout, true);
      const command: CommandIdentity = {
        organizationId: scope.organizationId,
        actorAuthUserId: user.id,
        operation: 'closure.undo',
        key,
      };
      const previous = await replay(tx, command, { closureId });
      if (previous.resourceId !== undefined) {
        const detail = await readDetail(tx, scope.organizationId, previous.resourceId);
        return {
          closureId: previous.resourceId,
          restoredCount: 0,
          skippedCount: 0,
          restored: [],
          skipped: [],
          detail,
        };
      }
      const [row] = await tx.execute<{
        result: {
          state: string;
          closureId?: string;
          restoredCount?: number;
          skippedCount?: number;
          restored?: ExtensionChange[];
          skipped?: Array<{
            membershipId: string;
            memberId: string;
            name?: string;
            extensionId: string;
            reason: 'changed' | 'successor_site';
          }>;
        } | Refused;
      }>(sql`
        SELECT private.undo_site_closure(
          ${scope.organizationId}::uuid, ${closureId}::uuid
        ) AS result
      `);
      const result = parseFunctionResult([row]);
      if (refused(result.state)) refuse(result.state);
      if (result.state !== 'ok') throw new CustomerDomainError('INTERNAL_ERROR');
      const restored = result.restored ?? [];
      await recordClosureChange(
        tx, user.id, scope.organizationId, closureId, command, previous.hash,
        restored.length > 0 ? 'closure.membership_undo' : null,
        closure.siteId, restored,
        {
          closureId,
          restoredCount: result.restoredCount ?? restored.length,
          skippedCount: result.skippedCount ?? 0,
        },
      );
      if (restored.length > 0) {
        await requeueMembersForAutoArchive(
          tx, this.config, scope.organizationId, restored.map((entry) => entry.memberId),
        );
      }
      const detail = await readDetail(tx, scope.organizationId, closureId);
      return {
        closureId,
        restoredCount: result.restoredCount ?? restored.length,
        skippedCount: result.skippedCount ?? 0,
        restored,
        skipped: result.skipped ?? [],
        detail,
      };
    }, deferred.validate).catch((error: unknown) => {
      throw translateCustomerDatabaseError(error);
    });
  }

  private async scope(
    tx: DatabaseTransaction,
    user: AuthenticatedUser,
    organizationId: string,
  ): Promise<CustomerScope> {
    return runObservedDatabaseTransaction('closure_scope', () => resolveScope(tx, user.id, organizationId));
  }
}

async function lockClosure(
  tx: DatabaseTransaction,
  scope: CustomerScope,
  closureId: string,
  rollout: RbacRolloutState,
  write: boolean,
): Promise<{ id: string; siteId: string }> {
  const [closure] = await tx
    .select({ id: siteClosures.id, siteId: siteClosures.siteId })
    .from(siteClosures)
    .where(and(eq(siteClosures.organizationId, scope.organizationId), eq(siteClosures.id, closureId)));
  if (!closure) throw new CustomerDomainError('NOT_FOUND');
  assertCustomerPermission(scope, {
    resource: 'closures',
    permission: 'closures.manage',
    siteId: closure.siteId,
  }, write, rollout);
  return closure;
}
