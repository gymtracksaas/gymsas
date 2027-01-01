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
  resolveScope,
} from '../customer-domain/scope/customer-scope.js';
import { bodyRecord } from '../customer-domain/validation/body.js';
import {
  boolean,
  enumValue,
  trimmedText,
  organizationHeader,
  uuid,
} from '../customer-domain/validation/scalars.js';
import type { IdentityReadBudget } from '../database/database.service.js';

export function scheduleDay(value: unknown): string {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value))
    invalidRequest();
  const day = new Date(value + 'T00:00:00Z');
  if (
    !Number.isFinite(day.getTime()) ||
    day.toISOString().slice(0, 10) !== value
  )
    invalidRequest();
  return value;
}
function scheduleTime(value: unknown): string {
  if (typeof value !== 'string' || !/^(?:[01]\d|2[0-3]):[0-5]\d$/.test(value))
    invalidRequest();
  return value;
}
function checkResult(state: string | undefined): void {
  if (state === 'saved') return;
  if (state === 'denied') throw new CustomerDomainError('FORBIDDEN');
  if (state === 'conflict') throw new CustomerDomainError('BUSINESS_CONFLICT');
  if (state === 'disabled' || state === 'invalid') invalidRequest();
  throw new CustomerDomainError('INTERNAL_ERROR');
}

@Injectable()
export class StaffScheduleService {
  constructor(
    private readonly gate: CredentialGateService,
    private readonly rollout: RbacRolloutState,
  ) {}

  read(
    user: AuthenticatedUser,
    header: unknown,
    rawSite: unknown,
    rawWeek: unknown,
    budget: IdentityReadBudget,
  ) {
    return this.gate
      .withAllowedIdentityRead(
        user,
        async (tx) => {
          const org = organizationHeader(header);
          const scope = await resolveScope(tx, user.id, org);
          assertCustomerPermission(
            scope,
            { resource: 'schedule', permission: 'schedule.read' },
            false,
            this.rollout,
          );
          const site = uuid(rawSite);
          assertCustomerPermission(
            scope,
            { resource: 'schedule', permission: 'schedule.read', siteId: site },
            false,
            this.rollout,
          );
          const week = scheduleDay(rawWeek);
          if (new Date(week + 'T00:00:00Z').getUTCDay() !== 1) invalidRequest();
          const canEdit =
            scope.organizationStatus === 'active' &&
            (scope.role === 'owner' ||
              (scope.role === 'custom' &&
                scope.permissions.has('schedule.edit') &&
                this.rollout.isActionEnabled('schedule.edit')));
          const canEditOwn=scope.organizationStatus==='active'&&(scope.role==='owner'||(scope.role==='custom'&&scope.permissions.has('schedule.own.edit')&&this.rollout.isActionEnabled('schedule.own.edit')));
          const [row] = await tx.execute<{
            result: unknown;
            exceptions: { seriesId: string; day: string }[];
          }>(
            sql`SELECT private.read_staff_schedule_week(${org}::uuid,${site}::uuid,${week}::date) AS result,
              CASE WHEN ${canEdit||canEditOwn} AND EXISTS(SELECT 1 FROM app.organization_schedule_settings WHERE organization_id=${org}::uuid AND enabled)
              THEN (SELECT COALESCE(jsonb_agg(jsonb_build_object('seriesId',e.series_id,'day',e.day::text) ORDER BY e.day),'[]'::jsonb)
                FROM app.staff_schedule_exceptions e WHERE e.organization_id=${org}::uuid AND e.day>=${week}::date AND NOT e.cancelled
                AND EXISTS(SELECT 1 FROM app.staff_schedule_shifts s WHERE s.organization_id=e.organization_id AND s.series_id=e.series_id AND s.site_id=${site}::uuid AND (${canEdit} OR s.staff_membership_id=${scope.membershipId??null}::uuid)))
              ELSE '[]'::jsonb END AS exceptions`,
          );
          if (!row?.result) throw new CustomerDomainError('FORBIDDEN');
          return {
            schedule: row.result,
            exceptions: row.exceptions,
            canEdit,canEditOwn,actorStaffId:scope.membershipId??null,
            canConfigure:
              scope.role === 'owner' && scope.organizationStatus === 'active',
          };
        },
        budget,
      )
      .catch((error: unknown) => {
        throw translateCustomerDatabaseError(error);
      });
  }

  configure(user: AuthenticatedUser, header: unknown, body: unknown) {
    return this.gate
      .withAllowedIdentityWrite(user, async (tx) => {
        const org = organizationHeader(header);
        const scope = await resolveScope(tx, user.id, org);
        if (scope.role !== 'owner') throw new CustomerDomainError('FORBIDDEN');
        assertActiveOrganization(scope);
        const input = bodyRecord(body, ['enabled']);
        const enabled = boolean(input.enabled);
        const [row] = await tx.execute<{ saved: boolean }>(
          sql`SELECT private.set_schedule_enabled(${org}::uuid,${enabled}) AS saved`,
        );
        if (!row?.saved) throw new CustomerDomainError('FORBIDDEN');
        return { enabled };
      })
      .catch((error: unknown) => {
        throw translateCustomerDatabaseError(error);
      });
  }

  create(user: AuthenticatedUser, header: unknown, body: unknown) {
    return this.gate
      .withAllowedIdentityWrite(user, async (tx) => {
        const org = organizationHeader(header);
        const scope = await resolveScope(tx, user.id, org);
        if (scope.role === 'manager')
          throw new CustomerDomainError('FORBIDDEN');
        assertCustomerPermission(
          scope,
          { resource: 'schedule', permission: 'schedule.edit' },
          true,
          this.rollout,
        );
        const input = bodyRecord(body, [
          'siteId',
          'staffId',
          'id',
          'day',
          'start',
          'end',
          'weekly',
        ]);
        const site = uuid(input.siteId);
        assertCustomerPermission(
          scope,
          { resource: 'schedule', permission: 'schedule.read', siteId: site },
          false,
          this.rollout,
        );
        assertCustomerPermission(
          scope,
          { resource: 'schedule', permission: 'schedule.edit', siteId: site },
          true,
          this.rollout,
        );
        const staff = uuid(input.staffId),
          id = uuid(input.id),
          day = scheduleDay(input.day),
          start = scheduleTime(input.start),
          end = scheduleTime(input.end),
          weekly = boolean(input.weekly);
        if (start === end) invalidRequest();
        const [row] = await tx.execute<{ state: string }>(
          sql`SELECT private.create_staff_schedule_shift(${org}::uuid,${site}::uuid,${staff}::uuid,${id}::uuid,${day}::date,${start}::time,${end}::time,${weekly}) AS state`,
        );
        checkResult(row?.state);
        return { id };
      })
      .catch((error: unknown) => {
        throw translateCustomerDatabaseError(error);
      });
  }
  change(user: AuthenticatedUser, header: unknown, body: unknown) {
    return this.gate
      .withAllowedIdentityWrite(user, async (tx) => {
        const org = organizationHeader(header);
        const scope = await resolveScope(tx, user.id, org);
        const input = bodyRecord(body, [
          'siteId',
          'seriesId',
          'day',
          'start',
          'end',
          'future',
          'remove',
          'reason',
        ]);
        const site = uuid(input.siteId),
          series = uuid(input.seriesId),
          day = scheduleDay(input.day);
        const reason=input.reason==null?'':trimmedText(input.reason,500);
        const future = boolean(input.future),
          remove = boolean(input.remove);
        const start = remove ? null : scheduleTime(input.start),
          end = remove ? null : scheduleTime(input.end);
        if (!remove && start === end) invalidRequest();
        assertCustomerPermission(
          scope,
          { resource: 'schedule', permission: 'schedule.read', siteId: site },
          false,
          this.rollout,
        );
        if(scope.role==='manager')throw new CustomerDomainError('FORBIDDEN');
        const colleague=scope.role==='owner'||(scope.permissions.has('schedule.edit')&&this.rollout.isActionEnabled('schedule.edit'));
        assertCustomerPermission(scope,{resource:'schedule',permission:colleague?'schedule.edit':'schedule.own.edit',siteId:site},true,this.rollout);
        const [row] = await tx.execute<{ state: string }>(
          sql`WITH context AS MATERIALIZED (SELECT set_config('gymtrack.schedule_change_reason',${reason},true)) SELECT ${colleague?sql`private.change_staff_schedule_shift`:sql`private.change_own_staff_schedule_shift`}(${org}::uuid,${site}::uuid,${series}::uuid,${day}::date,${start}::time,${end}::time,${future},${remove}) AS state FROM context`,
        );
        checkResult(row?.state);
        return { saved: true };
      })
      .catch((error: unknown) => {
        throw translateCustomerDatabaseError(error);
      });
  }

  history(user:AuthenticatedUser,header:unknown,site:unknown,person:unknown,series:unknown,from:unknown,until:unknown,budget:IdentityReadBudget){
    return this.gate.withAllowedIdentityRead(user,async tx=>{
      const org=organizationHeader(header),scope=await resolveScope(tx,user.id,org);
      assertCustomerPermission(scope,{resource:'schedule',permission:'schedule.read'},false,this.rollout);
      const siteId=site==null?null:uuid(site), personId=person==null?null:uuid(person),seriesId=series==null?null:uuid(series);
      const start=from==null?null:scheduleDay(from),end=until==null?null:scheduleDay(until);
      const [row]=await tx.execute<{items:unknown}>(sql`SELECT private.list_staff_schedule_history(${org}::uuid,${siteId}::uuid,${personId}::uuid,${seriesId}::uuid,${start}::date,${end}::date) AS items`);
      if(!row?.items)throw new CustomerDomainError('FORBIDDEN');
      return row.items;
    },budget).catch((error:unknown)=>{throw translateCustomerDatabaseError(error);});
  }

  copy(user: AuthenticatedUser, header: unknown, body: unknown) {
    return this.gate
      .withAllowedIdentityWrite(user, async (tx) => {
        const org = organizationHeader(header);
        const scope = await resolveScope(tx, user.id, org);
        const input = bodyRecord(body, ['siteId', 'week']);
        const site = uuid(input.siteId),
          week = scheduleDay(input.week);
        if (new Date(week + 'T00:00:00Z').getUTCDay() !== 1) invalidRequest();
        assertCustomerPermission(
          scope,
          { resource: 'schedule', permission: 'schedule.read', siteId: site },
          false,
          this.rollout,
        );
        assertCustomerPermission(
          scope,
          { resource: 'schedule', permission: 'schedule.edit', siteId: site },
          true,
          this.rollout,
        );
        const [row] = await tx.execute<{ copied: number }>(
          sql`SELECT private.copy_staff_schedule_week(${org}::uuid,${site}::uuid,${week}::date) AS copied`,
        );
        if (!row || row.copied < 0) throw new CustomerDomainError('FORBIDDEN');
        return { copied: row.copied };
      })
      .catch((error: unknown) => {
        throw translateCustomerDatabaseError(error);
      });
  }
  requests(user:AuthenticatedUser,header:unknown,budget:IdentityReadBudget){
    return this.gate.withAllowedIdentityRead(user,async tx=>{
      const org=organizationHeader(header),scope=await resolveScope(tx,user.id,org);
      assertActiveOrganization(scope);
      const [row]=await tx.execute<{result:unknown}>(sql`SELECT private.list_staff_schedule_requests(${org}::uuid) AS result`);
      if(!Array.isArray(row?.result))throw new CustomerDomainError('FORBIDDEN');
      return {items:row.result,actorStaffId:scope.membershipId??null};
    },budget).catch((error:unknown)=>{throw translateCustomerDatabaseError(error);});
  }

  propose(user:AuthenticatedUser,header:unknown,body:unknown){
    return this.gate.withAllowedIdentityWrite(user,async tx=>{
      const org=organizationHeader(header),scope=await resolveScope(tx,user.id,org);
      if(scope.role==='manager')throw new CustomerDomainError('FORBIDDEN');
      const b=bodyRecord(body,['id','kind','siteId','seriesId','day','recipientId','start','end','targetSiteId','targetSeriesId','targetDay','reason']);
      const id=uuid(b.id),site=uuid(b.siteId),series=uuid(b.seriesId),day=scheduleDay(b.day),recipient=uuid(b.recipientId),kind=enumValue(['replacement','swap'] as const)(b.kind);
      assertCustomerPermission(scope,{resource:'schedule',permission:'schedule.read',siteId:site},false,this.rollout);
      assertCustomerPermission(scope,{resource:'schedule',permission:'schedule.own.edit',siteId:site},true,this.rollout);
      const start=b.start===undefined?null:scheduleTime(b.start),end=b.end===undefined?null:scheduleTime(b.end);
      const targetSite=b.targetSiteId===undefined?null:uuid(b.targetSiteId),targetSeries=b.targetSeriesId===undefined?null:uuid(b.targetSeriesId),targetDay=b.targetDay===undefined?null:scheduleDay(b.targetDay);
      const reason=b.reason===undefined||b.reason===''?null:trimmedText(b.reason,500);
      if(targetSite)assertCustomerPermission(scope,{resource:'schedule',permission:'schedule.read',siteId:targetSite},false,this.rollout);
      const [row]=await tx.execute<{state:string}>(sql`SELECT private.propose_staff_schedule_request(${org}::uuid,${id}::uuid,${kind},${site}::uuid,${series}::uuid,${day}::date,${recipient}::uuid,${start}::time,${end}::time,${targetSite}::uuid,${targetSeries}::uuid,${targetDay}::date,${reason}) AS state`);
      if(!row||!['pending','accepted','refused','cancelled','stale'].includes(row.state))checkResult(row?.state);
      return {state:row?.state,id};
    }).catch((error:unknown)=>{throw translateCustomerDatabaseError(error);});
  }

  respond(user:AuthenticatedUser,header:unknown,body:unknown){
    return this.gate.withAllowedIdentityWrite(user,async tx=>{
      const org=organizationHeader(header),scope=await resolveScope(tx,user.id,org);
      assertActiveOrganization(scope);
      const b=bodyRecord(body,['id','action']),id=uuid(b.id),action=enumValue(['accept','refuse','cancel'] as const)(b.action);
      const [row]=await tx.execute<{state:string}>(sql`SELECT private.respond_staff_schedule_request(${org}::uuid,${id}::uuid,${action}) AS state`);
      if(!row||!['accepted','refused','cancelled','stale'].includes(row.state))checkResult(row?.state);
      return {state:row?.state,id};
    }).catch((error:unknown)=>{throw translateCustomerDatabaseError(error);});
  }

}
