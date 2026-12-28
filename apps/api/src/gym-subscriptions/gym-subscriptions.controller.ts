import { Body, Controller, Header, HttpCode, NotFoundException, Param, Patch, Post, UseFilters, UseGuards } from '@nestjs/common';
import { sql } from 'drizzle-orm';
import { AdminAuditService } from '../admin-provisioning/admin-audit.service.js';
import { lockOrganizationForAdminWrite } from '../admin-provisioning/organization-write-lock.js';
import { CredentialGateInService } from '../auth/auth.module.js';
import type { AuthenticatedUser } from '../auth/auth-user.js';
import { CredentialGateReadFilter } from '../auth/credential-gate-read.filter.js';
import { CredentialGateService } from '../auth/credential-gate.service.js';
import { CurrentUser } from '../auth/current-user.decorator.js';
import { SupabaseJwtGuard } from '../auth/supabase-jwt.guard.js';
import { bodyRecord, required, validatedFields } from '../customer-domain/validation/body.js';
import { boolean, date, nullable, uuid } from '../customer-domain/validation/scalars.js';
import type { DatabaseTransaction } from '../database/database.service.js';
import { PlatformAdminService } from '../platform-admin/platform-admin.service.js';
import {
  invalidSubscriptionDates, subscriptionConflict, subscriptionInput, withSubscriptionConflicts,
} from './gym-subscription.errors.js';
import { gymSubscriptionSection } from './gym-subscription-reads.js';

const newSubscription = {
  id: uuid, planId: uuid, startsOn: date, endsOn: nullable(date), trial: boolean, replacesCurrent: boolean,
};

function assignmentInput(raw: unknown) {
  const body = bodyRecord(raw, Object.keys(newSubscription));
  required(body, ['id', 'planId', 'startsOn']);
  const { id, planId, startsOn, endsOn, trial = false, replacesCurrent = false } = validatedFields(body, newSubscription);
  if (!id || !planId || !startsOn) throw new Error('Missing required subscription field');
  return { id, planId, startsOn, endsOn, trial, replacesCurrent };
}
type Assignment = ReturnType<typeof assignmentInput>;

type Prepared = {
  storedPlanId: string | null;
  storedOrganizationId: string | null;
  planActive: boolean | null;
  startsAt: string;
  endsAt: string | null;
  datesValid: boolean;
};

async function prepareAssignment(
  tx: DatabaseTransaction, organizationId: string, timezone: string, input: Assignment,
): Promise<Prepared> {
  const end = input.endsOn === undefined
    ? sql`(start.at AT TIME ZONE ${timezone} + make_interval(months => plan.duration_months)) AT TIME ZONE ${timezone}`
    : sql`${input.endsOn}::date::timestamp AT TIME ZONE ${timezone}`;
  const [row] = await tx.execute<Prepared>(sql`
    WITH start AS (
      SELECT CASE WHEN ${input.startsOn}::date = (statement_timestamp() AT TIME ZONE ${timezone})::date THEN statement_timestamp()
        ELSE ${input.startsOn}::date::timestamp AT TIME ZONE ${timezone} END AS at
    )
    SELECT stored.plan_id AS "storedPlanId", stored.organization_id AS "storedOrganizationId",
      plan.is_active AS "planActive",
      start.at::text AS "startsAt", dates.ends_at::text AS "endsAt",
      dates.ends_at IS NULL OR dates.ends_at > start.at AS "datesValid"
    FROM start
    LEFT JOIN private.gymtrack_plans AS plan ON plan.id = ${input.planId}
    LEFT JOIN app.gym_subscriptions AS stored ON stored.id = ${input.id}
    CROSS JOIN LATERAL (SELECT ${end} AS ends_at) AS dates
  `);
  if (!row) throw new Error('Missing subscription dates');
  if (row.storedOrganizationId !== null
    && (row.storedOrganizationId !== organizationId || row.storedPlanId !== input.planId)) {
    throw subscriptionConflict('SUBSCRIPTION_ID_REUSED');
  }
  return row;
}

@UseGuards(SupabaseJwtGuard)
@CredentialGateInService()
@UseFilters(CredentialGateReadFilter)
@Controller('v1/admin/organizations/:organizationId/subscriptions')
export class GymSubscriptionsController {
  constructor(
    private readonly gate: CredentialGateService,
    private readonly platformAdmins: PlatformAdminService,
    private readonly audit: AdminAuditService,
  ) {}

  @Post()
  @HttpCode(200)
  @Header('Cache-Control', 'private, no-store')
  assign(@CurrentUser() user: AuthenticatedUser, @Param('organizationId') rawOrganization: string, @Body() raw: unknown) {
    return this.change(user, rawOrganization, async (tx, organization) => {
      const input = subscriptionInput(() => assignmentInput(raw));
      if (input.trial && input.endsOn === null) throw invalidSubscriptionDates();
      const prepared = await prepareAssignment(tx, organization.id, organization.timezone, input);
      if (prepared.storedOrganizationId !== null) return;
      if (prepared.planActive === null) throw new NotFoundException('GymTrack plan not found');
      if (!prepared.planActive) throw subscriptionConflict('GYMTRACK_PLAN_INACTIVE');
      if (!prepared.datesValid) throw invalidSubscriptionDates();
      if (input.replacesCurrent) {
        await tx.execute(sql`
          UPDATE app.gym_subscriptions SET ends_at = ${prepared.startsAt}::timestamptz
          WHERE organization_id = ${organization.id} AND cancelled_at IS NULL
            AND starts_at < ${prepared.startsAt}::timestamptz
            AND (ends_at IS NULL OR ends_at > ${prepared.startsAt}::timestamptz)
        `);
      }
      await tx.execute(sql`
        INSERT INTO app.gym_subscriptions (
          id, organization_id, plan_id, plan_name, price_minor, duration_months, member_limit, is_trial,
          starts_at, ends_at, created_by_auth_user_id
        )
        SELECT ${input.id}, ${organization.id}, plan.id, plan.name, plan.price_minor, plan.duration_months, plan.member_limit,
          ${input.trial}, ${prepared.startsAt}::timestamptz, ${prepared.endsAt}::timestamptz, ${user.id}::uuid
        FROM private.gymtrack_plans AS plan WHERE plan.id = ${input.planId}
      `);
      await this.record(tx, user, organization.id, 'gym_subscription.assigned', input.id, {
        planId: input.planId, startsAt: prepared.startsAt, endsAt: prepared.endsAt, trial: input.trial,
        replacesCurrent: input.replacesCurrent,
      });
    });
  }

  @Patch(':subscriptionId')
  @Header('Cache-Control', 'private, no-store')
  changeEnd(
    @CurrentUser() user: AuthenticatedUser,
    @Param('organizationId') rawOrganization: string,
    @Param('subscriptionId') rawId: string,
    @Body() raw: unknown,
  ) {
    return this.change(user, rawOrganization, async (tx, organization) => {
      const { id, endsOn } = subscriptionInput(() => {
        const body = bodyRecord(raw, ['endsOn']);
        required(body, ['endsOn']);
        return { id: uuid(rawId), endsOn: nullable(date)(body.endsOn) };
      });
      const [saved] = await tx.execute<{ endsAt: string | null }>(sql`
        UPDATE app.gym_subscriptions SET ends_at = ${endsOn}::date::timestamp AT TIME ZONE ${organization.timezone}
        WHERE id = ${id} AND organization_id = ${organization.id} AND cancelled_at IS NULL
        RETURNING ends_at::text AS "endsAt"
      `);
      if (!saved) throw new NotFoundException('Subscription not found');
      await this.record(tx, user, organization.id, 'gym_subscription.end_changed', id, { endsAt: saved.endsAt });
    });
  }

  @Post(':subscriptionId/cancel')
  @HttpCode(200)
  @Header('Cache-Control', 'private, no-store')
  cancel(
    @CurrentUser() user: AuthenticatedUser,
    @Param('organizationId') rawOrganization: string,
    @Param('subscriptionId') rawId: string,
  ) {
    return this.change(user, rawOrganization, async (tx, organization) => {
      const id = subscriptionInput(() => uuid(rawId));
      const [stored] = await tx.execute<{ started: boolean; cancelled: boolean }>(sql`
        SELECT starts_at <= statement_timestamp() AS started, cancelled_at IS NOT NULL AS cancelled
        FROM app.gym_subscriptions WHERE id = ${id} AND organization_id = ${organization.id}
      `);
      if (!stored) throw new NotFoundException('Subscription not found');
      if (stored.cancelled) return;
      if (stored.started) throw subscriptionConflict('SUBSCRIPTION_STARTED');
      await tx.execute(sql`UPDATE app.gym_subscriptions SET cancelled_at = now() WHERE id = ${id}`);
      await this.record(tx, user, organization.id, 'gym_subscription.cancelled', id, {});
    });
  }

  private change(
    user: AuthenticatedUser,
    rawOrganization: string,
    work: (tx: DatabaseTransaction, organization: { id: string; timezone: string }) => Promise<void>,
  ) {
    return withSubscriptionConflicts(this.gate.withAllowedIdentityWrite(user, async (tx) => {
      await this.platformAdmins.require(tx, user.id);
      const organizationId = subscriptionInput(() => uuid(rawOrganization));
      const organization = await lockOrganizationForAdminWrite(tx, organizationId);
      if (!organization) throw new NotFoundException('Organization not found');
      await work(tx, organization);
      return gymSubscriptionSection(tx, organizationId);
    }));
  }

  private record(
    tx: DatabaseTransaction, user: AuthenticatedUser, organizationId: string, eventType: string, resourceId: string,
    metadata: Record<string, unknown>,
  ) {
    return this.audit.record(tx, {
      actorAuthUserId: user.id, eventType, organizationId, resourceType: 'gym_subscription', resourceId, metadata,
    });
  }
}
