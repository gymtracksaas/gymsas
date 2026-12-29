import { BadRequestException, Body, Controller, Get, Header, HttpCode, NotFoundException, Param, Patch, Post, UseFilters, UseGuards } from '@nestjs/common';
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
import {
  adminActorLabel,
  cancelSubscriptionPayment,
  previewSubscriptionPaymentCancellation,
  recordSubscriptionPayment,
} from './gym-subscription-payments.js';
import { adminWhatsappTarget, gymSubscriptionSection } from './gym-subscription-reads.js';
import { diffCalendarDays } from './subscription-end-date.js';

const newSubscription = {
  id: uuid, planId: uuid, startsOn: date, endsOn: nullable(date), trial: boolean, replacesCurrent: boolean,
};

function optionalReason(value: unknown): string | undefined {
  if (value === undefined) return undefined;
  if (typeof value !== 'string') throw new BadRequestException('Invalid reason');
  const trimmed = value.trim();
  if (trimmed.length === 0 || trimmed.length > 300) throw new BadRequestException('Invalid reason');
  return trimmed;
}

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
          starts_at, ends_at, base_ends_at, created_by_auth_user_id
        )
        SELECT ${input.id}, ${organization.id}, plan.id, plan.name, plan.price_minor, plan.duration_months, plan.member_limit,
          ${input.trial}, ${prepared.startsAt}::timestamptz, ${prepared.endsAt}::timestamptz,
          ${prepared.endsAt}::timestamptz, ${user.id}::uuid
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
      if (typeof raw === 'object' && raw !== null && 'days' in raw) {
        const body = subscriptionInput(() => bodyRecord(raw, ['days', 'reason', 'expectedEndsAt']));
        const days = body.days;
        const reason = optionalReason(body.reason);
        const expected = body.expectedEndsAt;
        if (typeof days !== 'number' || !Number.isInteger(days) || days < 1 || days > 30 || !reason ||
          typeof expected !== 'string' || expected.length > 30 || !Number.isFinite(Date.parse(expected))) {
          throw new BadRequestException('Expected 1–30 days, a reason and the current trial end');
        }
        const id = subscriptionInput(() => uuid(rawId));
        const [saved] = await tx.execute<{ previous: string; deadline: string }>(sql`
          WITH candidate AS (
            SELECT id, ends_at AS previous,
              ((greatest(ends_at, statement_timestamp()) AT TIME ZONE ${organization.timezone})
                + make_interval(days => ${days}::int)) AT TIME ZONE ${organization.timezone} AS deadline
            FROM app.gym_subscriptions
            WHERE id = ${id} AND organization_id = ${organization.id} AND is_trial AND cancelled_at IS NULL
              AND starts_at <= statement_timestamp() AND date_trunc('milliseconds', ends_at) = ${new Date(expected).toISOString()}::timestamptz
            FOR UPDATE
          ), changed AS (
            UPDATE app.gym_subscriptions s SET ends_at = c.deadline, base_ends_at = c.deadline
            FROM candidate c WHERE s.id = c.id RETURNING c.previous, c.deadline
          )
          INSERT INTO private.gym_subscription_extensions
            (organization_id, subscription_id, days, reason, created_by_auth_user_id, created_by_label, trial_previous, trial_deadline)
          SELECT ${organization.id}, ${id}, ${days}, ${reason}, ${user.id}, ${adminActorLabel(user)}, previous, deadline FROM changed
          RETURNING trial_previous::text AS previous, trial_deadline::text AS deadline
        `);
        if (!saved) throw subscriptionConflict('TRIAL_CHANGED');
        await this.record(tx, user, organization.id, 'gym_subscription.end_changed', id, {
          endsAt: saved.deadline, previousEndsAt: saved.previous, deltaDays: days, reason,
        });
        return;
      }
      const { id, endsOn, reason } = subscriptionInput(() => {
        const body = bodyRecord(raw, ['endsOn', 'reason']);
        required(body, ['endsOn']);
        return {
          id: uuid(rawId),
          endsOn: nullable(date)(body.endsOn),
          reason: optionalReason(body.reason),
        };
      });
      const [current] = await tx.execute<{ trial: boolean; currentEndsOn: string | null }>(sql`
        SELECT is_trial AS trial, to_char(ends_at AT TIME ZONE ${organization.timezone}, 'YYYY-MM-DD') AS "currentEndsOn"
        FROM app.gym_subscriptions
        WHERE id = ${id} AND organization_id = ${organization.id} AND cancelled_at IS NULL
      `);
      if (!current) throw new NotFoundException('Subscription not found');
      if (current.trial) throw invalidSubscriptionDates();
      if (endsOn !== null && current.currentEndsOn !== null) {
        const deltaDays = diffCalendarDays(current.currentEndsOn, endsOn);
        if (deltaDays !== 0) {
          if (deltaDays < -3660 || deltaDays > 3660) throw invalidSubscriptionDates();
          await tx.execute(sql`
            INSERT INTO private.gym_subscription_extensions (
              organization_id, subscription_id, days, reason, created_by_auth_user_id, created_by_label
            ) VALUES (
              ${organization.id}::uuid, ${id}::uuid, ${deltaDays},
              ${reason ?? 'Manual end date adjustment'}, ${user.id}::uuid, ${adminActorLabel(user)}
            )
          `);
        }
        const [saved] = await tx.execute<{ endsAt: string | null }>(sql`
          UPDATE app.gym_subscriptions SET ends_at = ${endsOn}::date::timestamp AT TIME ZONE ${organization.timezone}
          WHERE id = ${id} AND organization_id = ${organization.id} AND cancelled_at IS NULL
          RETURNING ends_at::text AS "endsAt"
        `);
        if (!saved) throw new NotFoundException('Subscription not found');
        await this.record(tx, user, organization.id, 'gym_subscription.end_changed', id, {
          endsAt: saved.endsAt, deltaDays, reason: reason ?? null,
        });
        return;
      }
      const [saved] = await tx.execute<{ endsAt: string | null }>(sql`
        UPDATE app.gym_subscriptions
        SET ends_at = ${endsOn}::date::timestamp AT TIME ZONE ${organization.timezone},
          base_ends_at = ${endsOn}::date::timestamp AT TIME ZONE ${organization.timezone}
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

  @Post(':subscriptionId/payments')
  @HttpCode(200)
  @Header('Cache-Control', 'private, no-store')
  recordPayment(
    @CurrentUser() user: AuthenticatedUser,
    @Param('organizationId') rawOrganization: string,
    @Param('subscriptionId') rawSubscriptionId: string,
    @Body() raw: unknown,
  ) {
    return this.change(user, rawOrganization, async (tx, organization) => {
      const result = await recordSubscriptionPayment(tx, user, organization, rawSubscriptionId, raw);
      if (result.recorded) {
        await this.record(
          tx, user, organization.id, 'gym_subscription.payment_recorded', result.paymentId, result.metadata ?? {},
        );
      }
    });
  }

  @Get('payments/:paymentId/cancel-preview')
  @Header('Cache-Control', 'private, no-store')
  previewCancelPayment(
    @CurrentUser() user: AuthenticatedUser,
    @Param('organizationId') rawOrganization: string,
    @Param('paymentId') rawPaymentId: string,
  ) {
    return this.gate.withAllowedIdentityRead(user, async (tx) => {
      await this.platformAdmins.require(tx, user.id);
      const organizationId = subscriptionInput(() => uuid(rawOrganization));
      const [organization] = await tx.execute<{ id: string; timezone: string }>(sql`
        SELECT id, timezone FROM app.organizations WHERE id = ${organizationId}::uuid
      `);
      if (!organization) throw new NotFoundException('Organization not found');
      return previewSubscriptionPaymentCancellation(tx, organization, rawPaymentId);
    });
  }

  @Post('payments/:paymentId/cancel')
  @HttpCode(200)
  @Header('Cache-Control', 'private, no-store')
  cancelPayment(
    @CurrentUser() user: AuthenticatedUser,
    @Param('organizationId') rawOrganization: string,
    @Param('paymentId') rawPaymentId: string,
    @Body() raw: unknown,
  ) {
    return this.change(user, rawOrganization, async (tx, organization) => {
      const result = await cancelSubscriptionPayment(tx, user, organization, rawPaymentId, raw);
      if (result.cancelled) {
        await this.record(
          tx, user, organization.id, 'gym_subscription.payment_cancelled', result.paymentId, result.metadata ?? {},
        );
      }
    });
  }

  @Post('whatsapp-check')
  @HttpCode(200)
  @Header('Cache-Control', 'private, no-store')
  whatsappCheck(
    @CurrentUser() user: AuthenticatedUser,
    @Param('organizationId') rawOrganization: string,
  ) {
    return this.gate.withAllowedIdentityRead(user, async (tx) => {
      await this.platformAdmins.require(tx, user.id);
      const organizationId = subscriptionInput(() => uuid(rawOrganization));
      const target = await adminWhatsappTarget(tx, organizationId);
      if (!target) throw new NotFoundException('Organization not found');
      return target;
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
