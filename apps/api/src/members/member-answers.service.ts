import { Injectable } from '@nestjs/common';
import { sql } from 'drizzle-orm';
import type { AuthenticatedUser } from '../auth/auth-user.js';
import { CredentialGateService } from '../auth/credential-gate.service.js';
import { RbacRolloutState } from '../authorization/rbac-rollout.js';
import {
  CustomerDomainError,
  invalidRequest,
} from '../customer-domain/errors/customer-domain.error.js';
import { translateCustomerDatabaseError } from '../customer-domain/errors/database-errors.js';
import {
  assertActiveOrganization,
  assertCustomerPermission,
  isCustomerPermissionEffective,
  resolveScope,
} from '../customer-domain/scope/customer-scope.js';
import { bodyRecord } from '../customer-domain/validation/body.js';
import {
  boolean,
  organizationHeader,
  uuid,
} from '../customer-domain/validation/scalars.js';
import type { IdentityReadBudget } from '../database/database.service.js';

const answers = ['will_pay', 'returns_soon', 'not_returning'] as const;
const reasons = [
  'price',
  'moved',
  'no_time',
  'other_gym',
  'personal',
  'other',
] as const;
function oneOf<T extends string>(raw: unknown, values: readonly T[]): T {
  const value = values.find((item) => item === raw);
  if (!value) invalidRequest();
  return value;
}
export function memberAnswerInput(raw: unknown) {
  const input = bodyRecord(raw, [
    'id',
    'answer',
    'reason',
    'note',
    'confirmArchive',
    'confirmRunningMembership',
  ]);
  const answer = oneOf(input.answer, answers);
  const reason =
    input.reason === null || input.reason === undefined
      ? null
      : oneOf(input.reason, reasons);
  if (reason && answer !== 'not_returning') invalidRequest();
  const note =
    input.note === null || input.note === undefined ? null : input.note;
  if (note !== null && (typeof note !== 'string' || note.trim().length > 500))
    invalidRequest();
  return {
    id: uuid(input.id),
    answer,
    reason,
    note: typeof note === 'string' ? note.trim() || null : null,
    archive:
      input.confirmArchive === undefined
        ? false
        : boolean(input.confirmArchive),
    confirmRunning:
      input.confirmRunningMembership === undefined
        ? false
        : boolean(input.confirmRunningMembership),
  };
}
function answerState(state: string | undefined) {
  if (
    state === 'recorded' ||
    state === 'pending' ||
    state === 'dismissed' ||
    state === 'departed'
  )
    return { state };
  if (state === 'denied') throw new CustomerDomainError('FORBIDDEN');
  if (state === 'not_found') throw new CustomerDomainError('NOT_FOUND');
  if (state === 'running_membership')
    throw new CustomerDomainError('MEMBERSHIP_STILL_RUNNING');
  if (state === 'inactive')
    throw new CustomerDomainError('ORGANIZATION_NOT_ACTIVE');
  if (state === 'conflict') throw new CustomerDomainError('BUSINESS_CONFLICT');
  if (state === 'invalid') invalidRequest();
  throw new CustomerDomainError('INTERNAL_ERROR');
}
@Injectable()
export class MemberAnswersService {
  constructor(
    private readonly gate: CredentialGateService,
    private readonly rollout: RbacRolloutState,
  ) {}
  list(
    user: AuthenticatedUser,
    header: unknown,
    rawMember: unknown,
    budget: IdentityReadBudget,
    rawOffset: unknown = undefined,
  ) {
    return this.gate
      .withAllowedIdentityRead(
        user,
        async (tx) => {
          const org = organizationHeader(header);
          const scope = await resolveScope(tx, user.id, org);
          assertCustomerPermission(
            scope,
            { resource: 'members', permission: 'members.read' },
            false,
            this.rollout,
          );
          const member = uuid(rawMember);
          const offset =
            rawOffset === undefined
              ? 0
              : typeof rawOffset === 'string' && /^\d+$/.test(rawOffset)
                ? Number(rawOffset)
                : -1;
          if (!Number.isSafeInteger(offset) || offset < 0 || offset > 100000)
            invalidRequest();
          const [row] = await tx.execute<{ siteId: string }>(
            sql`SELECT site_id AS "siteId" FROM app.customers WHERE organization_id=${org}::uuid AND id=${member}::uuid`,
          );
          if (!row) throw new CustomerDomainError('NOT_FOUND');
          assertCustomerPermission(
            scope,
            {
              resource: 'members',
              permission: 'members.read',
              siteId: row.siteId,
            },
            false,
            this.rollout,
          );
          const items = await tx.execute<{
            id: string;
            answer: string;
            reason: string | null;
            note: string | null;
            actorName: string;
            createdAt: string;
            state: string;
          }>(sql`
        SELECT id,answer,reason,note,CASE WHEN actor_name='Personnel' THEN actor_name||' · '||right(actor_auth_user_id::text,6) ELSE actor_name END AS "actorName",created_at::text AS "createdAt",CASE WHEN state='pending' AND EXISTS (SELECT 1 FROM app.member_archive_events ev WHERE ev.organization_id=member_answers.organization_id AND ev.customer_id=member_answers.customer_id AND ev.id>member_answers.archive_cycle) THEN 'dismissed' ELSE state END AS state
        FROM app.member_answers WHERE organization_id=${org}::uuid AND customer_id=${member}::uuid ORDER BY created_at DESC,id DESC LIMIT 101 OFFSET ${offset}`);
          return {
            items: items.slice(0, 100),
            hasMore: items.length > 100,
            canArchive:
              scope.role === 'owner' ||
              (scope.role === 'custom' &&
                isCustomerPermissionEffective(
                  scope,
                  {
                    resource: 'members',
                    permission: 'members.archive',
                    siteId: row.siteId,
                  },
                  this.rollout,
                )),
            canResolve: scope.role === 'owner',
          };
        },
        budget,
      )
      .catch((error: unknown) => {
        throw translateCustomerDatabaseError(error);
      });
  }
  save(
    user: AuthenticatedUser,
    header: unknown,
    rawMember: unknown,
    raw: unknown,
  ) {
    return this.gate
      .withAllowedIdentityWrite(user, async (tx) => {
        const org = organizationHeader(header);
        const scope = await resolveScope(tx, user.id, org);
        assertCustomerPermission(
          scope,
          { resource: 'members', permission: 'members.update' },
          true,
          this.rollout,
        );
        assertCustomerPermission(
          scope,
          { resource: 'members', permission: 'members.read' },
          false,
          this.rollout,
        );
        const member = uuid(rawMember);
        const input = memberAnswerInput(raw);
        const archive =
          input.archive &&
          (scope.role === 'owner' ||
            (scope.role === 'custom' &&
              isCustomerPermissionEffective(
                scope,
                { resource: 'members', permission: 'members.archive' },
                this.rollout,
              )));
        const [row] = await tx.execute<{ state: string }>(
          sql`SELECT private.record_member_answer(${org}::uuid,${member}::uuid,${input.id}::uuid,${input.answer},${input.reason},${input.note},${input.confirmRunning},${archive}) AS state`,
        );
        return answerState(row?.state);
      })
      .catch((error: unknown) => {
        throw translateCustomerDatabaseError(error);
      });
  }
  resolve(
    user: AuthenticatedUser,
    header: unknown,
    rawMember: unknown,
    rawAnswer: unknown,
    raw: unknown,
  ) {
    return this.gate
      .withAllowedIdentityWrite(user, async (tx) => {
        const org = organizationHeader(header);
        const scope = await resolveScope(tx, user.id, org);
        if (scope.role !== 'owner') throw new CustomerDomainError('FORBIDDEN');
        assertActiveOrganization(scope);
        const member = uuid(rawMember),
          answer = uuid(rawAnswer),
          input = bodyRecord(raw, ['archive', 'confirmRunningMembership']);
        const archive = boolean(input.archive),
          confirm =
            input.confirmRunningMembership === undefined
              ? false
              : boolean(input.confirmRunningMembership);
        const [row] = await tx.execute<{ state: string }>(
          sql`SELECT private.resolve_member_answer(${org}::uuid,${member}::uuid,${answer}::uuid,${archive},${confirm}) AS state`,
        );
        return answerState(row?.state);
      })
      .catch((error: unknown) => {
        throw translateCustomerDatabaseError(error);
      });
  }
  totals(
    user: AuthenticatedUser,
    header: unknown,
    rawMonth: unknown,
    budget: IdentityReadBudget,
  ) {
    return this.gate
      .withAllowedIdentityRead(
        user,
        async (tx) => {
          const org = organizationHeader(header);
          const scope = await resolveScope(tx, user.id, org);
          if (scope.role !== 'owner')
            throw new CustomerDomainError('FORBIDDEN');
          if (
            typeof rawMonth !== 'string' ||
            !/^\d{4}-(0[1-9]|1[0-2])$/.test(rawMonth)
          )
            invalidRequest();
          const date = rawMonth + '-01';
          const items = await tx.execute<{ reason: string; count: number }>(sql`
        SELECT COALESCE(answer.reason,'unspecified') AS reason,count(*)::int AS count
        FROM app.member_answers answer JOIN app.member_archive_events event ON event.id=answer.archive_event_id
        JOIN app.sites site ON site.organization_id=answer.organization_id AND site.id=answer.site_id
        WHERE answer.organization_id=${org}::uuid AND answer.state='departed'
          AND event.occurred_at >= (${date}::date::timestamp AT TIME ZONE site.timezone)
          AND event.occurred_at < ((${date}::date+interval '1 month') AT TIME ZONE site.timezone)
        GROUP BY answer.reason ORDER BY reason`);
          const [automatic] = await tx.execute<{ count: number }>(sql`
            SELECT count(*)::int AS count FROM app.member_archive_events event
            JOIN app.customers member ON member.organization_id=event.organization_id AND member.id=event.customer_id
            JOIN app.sites site ON site.organization_id=member.organization_id AND site.id=member.site_id
            WHERE event.organization_id=${org}::uuid AND event.action='archived' AND event.origin='automatic'
            AND event.occurred_at >= (${date}::date::timestamp AT TIME ZONE site.timezone)
            AND event.occurred_at < ((${date}::date+interval '1 month') AT TIME ZONE site.timezone)`);
          return { items, automatic: automatic?.count ?? 0 };
        },
        budget,
      )
      .catch((error: unknown) => {
        throw translateCustomerDatabaseError(error);
      });
  }
}
