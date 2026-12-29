import { Body, Controller, Get, Header, NotFoundException, Param, Patch, Post, UseFilters, UseGuards } from '@nestjs/common';
import { sql, type SQL } from 'drizzle-orm';
import { AdminAuditService } from '../admin-provisioning/admin-audit.service.js';
import { CredentialGateInService } from '../auth/auth.module.js';
import type { AuthenticatedUser } from '../auth/auth-user.js';
import { CredentialGateReadFilter } from '../auth/credential-gate-read.filter.js';
import { CredentialGateService } from '../auth/credential-gate.service.js';
import { CurrentUser } from '../auth/current-user.decorator.js';
import { SupabaseJwtGuard } from '../auth/supabase-jwt.guard.js';
import { bodyRecord, required, validatedFields } from '../customer-domain/validation/body.js';
import { boolean, trimmedText, uuid, wholeNumber } from '../customer-domain/validation/scalars.js';
import { PlatformAdminService } from '../platform-admin/platform-admin.service.js';
import { subscriptionInput, withSubscriptionConflicts } from './gym-subscription.errors.js';
import type { GymtrackPlan } from './gym-subscription-reads.js';

const planFields = {
  name: (value: unknown) => trimmedText(value, 80),
  priceMinor: wholeNumber(0, 100_000_000),
  durationMonths: wholeNumber(1, 60),
  memberLimit: wholeNumber(1, 1_000_000),
};
const planColumns = {
  name: 'name', priceMinor: 'price_minor', durationMonths: 'duration_months', memberLimit: 'member_limit', active: 'is_active',
} as const;
type PlanField = keyof typeof planColumns;

const planRow = sql`id, name, price_minor::int AS "priceMinor", duration_months AS "durationMonths",
  member_limit AS "memberLimit", is_active AS active`;

const isPlanField = (value: string): value is PlanField => value in planColumns;

@UseGuards(SupabaseJwtGuard)
@CredentialGateInService()
@UseFilters(CredentialGateReadFilter)
@Controller('v1/admin/gymtrack-plans')
export class GymtrackPlansController {
  constructor(
    private readonly gate: CredentialGateService,
    private readonly platformAdmins: PlatformAdminService,
    private readonly audit: AdminAuditService,
  ) {}

  @Get()
  @Header('Cache-Control', 'private, no-store')
  list(@CurrentUser() user: AuthenticatedUser) {
    return this.gate.withAllowedIdentityRead(user, async (tx) => {
      await this.platformAdmins.require(tx, user.id);
      return {
        items: [...await tx.execute<GymtrackPlan>(sql`
          SELECT ${planRow} FROM private.gymtrack_plans ORDER BY is_active DESC, lower(name)
        `)],
      };
    });
  }

  @Post()
  @Header('Cache-Control', 'private, no-store')
  create(@CurrentUser() user: AuthenticatedUser, @Body() raw: unknown) {
    return withSubscriptionConflicts(this.gate.withAllowedIdentityWrite(user, async (tx) => {
      await this.platformAdmins.require(tx, user.id);
      const input = subscriptionInput(() => {
        const body = bodyRecord(raw, Object.keys(planFields));
        required(body, Object.keys(planFields));
        return validatedFields(body, planFields);
      });
      const [plan] = await tx.execute<GymtrackPlan>(sql`
        INSERT INTO private.gymtrack_plans (name, price_minor, duration_months, member_limit)
        VALUES (${input.name}, ${input.priceMinor}, ${input.durationMonths}, ${input.memberLimit})
        RETURNING ${planRow}
      `);
      if (!plan) throw new Error('Missing GymTrack plan');
      await this.audit.record(tx, {
        actorAuthUserId: user.id, eventType: 'gymtrack_plan.created', resourceType: 'gymtrack_plan', resourceId: plan.id,
        metadata: { ...input },
      });
      return plan;
    }));
  }

  @Patch(':planId')
  @Header('Cache-Control', 'private, no-store')
  update(@CurrentUser() user: AuthenticatedUser, @Param('planId') rawId: string, @Body() raw: unknown) {
    return withSubscriptionConflicts(this.gate.withAllowedIdentityWrite(user, async (tx) => {
      await this.platformAdmins.require(tx, user.id);
      const { planId, input } = subscriptionInput(() => {
        const fields = { ...planFields, active: boolean };
        return { planId: uuid(rawId), input: validatedFields(bodyRecord(raw, Object.keys(fields), true), fields) };
      });
      const changes: SQL[] = Object.entries(input).flatMap(([field, value]) =>
        isPlanField(field) ? [sql`${sql.identifier(planColumns[field])} = ${value}`] : []);
      const [plan] = await tx.execute<GymtrackPlan>(sql`
        UPDATE private.gymtrack_plans SET ${sql.join(changes, sql`, `)}, updated_at = now()
        WHERE id = ${planId}
        RETURNING ${planRow}
      `);
      if (!plan) throw new NotFoundException('GymTrack plan not found');
      await this.audit.record(tx, {
        actorAuthUserId: user.id, eventType: 'gymtrack_plan.updated', resourceType: 'gymtrack_plan', resourceId: plan.id,
        metadata: { ...input },
      });
      return plan;
    }));
  }
}
