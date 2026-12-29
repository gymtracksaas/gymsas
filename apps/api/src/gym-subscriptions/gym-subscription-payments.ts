import { BadRequestException, NotFoundException } from '@nestjs/common';
import { sql } from 'drizzle-orm';
import type { AuthenticatedUser } from '../auth/auth-user.js';
import { bodyRecord, required, validatedFields } from '../customer-domain/validation/body.js';
import { date, nullable, uuid } from '../customer-domain/validation/scalars.js';
import type { DatabaseTransaction } from '../database/database.service.js';
import {
  invalidSubscriptionDates,
  paymentCancelRecalculationRequired,
  subscriptionConflict,
  subscriptionInput,
} from './gym-subscription.errors.js';
import {
  computePaymentPeriod,
  diffCalendarDays,
  hasLaterTimelineEvents,
  inferPaymentDuration,
  recalculateSubscriptionEnd,
  timelineVersionFor,
  type SubscriptionTimelineEvent,
} from './subscription-end-date.js';

export function adminActorLabel(user: AuthenticatedUser): string {
  const email = user.email?.trim();
  if (email && email.length <= 255) return email;
  return user.id;
}

function trimmedText(min: number, max: number) {
  return (value: unknown): string => {
    if (typeof value !== 'string') throw new BadRequestException('Invalid text field');
    const trimmed = value.trim();
    if (trimmed.length < min || trimmed.length > max) throw new BadRequestException('Invalid text field length');
    return trimmed;
  };
}

function boundedInteger(min: number, max: number) {
  return (value: unknown): number => {
    if (typeof value !== 'number' || !Number.isInteger(value) || value < min || value > max) {
      throw new BadRequestException('Invalid integer field');
    }
    return value;
  };
}

const recordPaymentFields = {
  id: uuid,
  amountMinor: boundedInteger(0, 100_000_000),
  paidOn: date,
  methodNote: trimmedText(1, 200),
  newEndsOn: date,
  durationMonths: boundedInteger(1, 60),
};

const cancelPaymentFields = {
  reason: trimmedText(1, 300),
  expectedTimelineVersion: trimmedText(1, 64),
  confirmedEndsOn: nullable(date),
  correctionReason: trimmedText(1, 300),
};

type ExistingPaymentRow = {
  organizationId: string;
  subscriptionId: string;
  amountMinor: string | number;
  paidOn: string;
  methodNote: string;
};

type SubscriptionRow = {
  id: string;
  durationMonths: number | null;
  cancelledAt: string | null;
  currentEndsOn: string | null;
  baseEndsOn: string | null;
};

type PaymentTargetRow = {
  id: string;
  subscriptionId: string;
  recordedAt: string;
  cancelledAt: string | null;
  currentEndsOn: string | null;
  baseEndsOn: string | null;
};

type TimelineData = {
  target: PaymentTargetRow;
  allEvents: SubscriptionTimelineEvent[];
  remainingEvents: SubscriptionTimelineEvent[];
  hasLaterEvents: boolean;
  proposedEndsOn: string | null;
  timelineVersion: string;
};

async function loadCancellationTimeline(
  tx: DatabaseTransaction,
  organizationId: string,
  timezone: string,
  paymentId: string,
): Promise<TimelineData> {
  const [target] = await tx.execute<PaymentTargetRow>(sql`
    SELECT
      p.id,
      p.subscription_id AS "subscriptionId",
      p.recorded_at::text AS "recordedAt",
      p.cancelled_at::text AS "cancelledAt",
      to_char(s.ends_at AT TIME ZONE ${timezone}, 'YYYY-MM-DD') AS "currentEndsOn",
      to_char(s.base_ends_at AT TIME ZONE ${timezone}, 'YYYY-MM-DD') AS "baseEndsOn"
    FROM private.gym_subscription_payments AS p
    JOIN app.gym_subscriptions AS s
      ON s.organization_id = p.organization_id AND s.id = p.subscription_id
    WHERE p.id = ${paymentId}::uuid AND p.organization_id = ${organizationId}::uuid
  `);
  if (!target) throw new NotFoundException('Payment not found');

  const [paymentRows, extensionRows] = await Promise.all([
    tx.execute<{
      id: string;
      at: string;
      paidOn: string;
      durationMonths: number;
      durationDays: number;
      startedFrom: 'previous_end' | 'payment_date';
    }>(sql`
      SELECT
        id,
        recorded_at::text AS at,
        to_char(paid_on, 'YYYY-MM-DD') AS "paidOn",
        duration_months AS "durationMonths",
        duration_days AS "durationDays",
        started_from AS "startedFrom"
      FROM private.gym_subscription_payments
      WHERE organization_id = ${organizationId}::uuid
        AND subscription_id = ${target.subscriptionId}::uuid
        AND cancelled_at IS NULL
      ORDER BY recorded_at ASC, id ASC
    `),
    tx.execute<{ id: string; at: string; days: number }>(sql`
      SELECT id, created_at::text AS at, days
      FROM private.gym_subscription_extensions
      WHERE trial_deadline IS NULL
        AND organization_id = ${organizationId}::uuid
        AND subscription_id = ${target.subscriptionId}::uuid
      ORDER BY created_at ASC, id ASC
    `),
  ]);

  const allEvents: SubscriptionTimelineEvent[] = [
    ...paymentRows.map((row) => ({
      kind: 'payment' as const,
      id: row.id,
      at: new Date(row.at).toISOString(),
      paidOn: row.paidOn,
      durationMonths: Number(row.durationMonths),
      durationDays: Number(row.durationDays),
      startedFrom: row.startedFrom,
    })),
    ...extensionRows.map((row) => ({
      kind: 'extension' as const,
      id: row.id,
      at: new Date(row.at).toISOString(),
      days: Number(row.days),
    })),
  ];
  const targetAt = new Date(target.recordedAt).toISOString();
  const remainingEvents = allEvents.filter((e) => !(e.kind === 'payment' && e.id === target.id));
  const hasLaterEvents = hasLaterTimelineEvents({ id: target.id, at: targetAt }, allEvents);
  const proposedEndsOn = recalculateSubscriptionEnd({
    baseEndsOn: target.baseEndsOn,
    events: remainingEvents,
  });
  const timelineVersion = timelineVersionFor(target.baseEndsOn, allEvents);
  return { target, allEvents, remainingEvents, hasLaterEvents, proposedEndsOn, timelineVersion };
}

export async function recordSubscriptionPayment(
  tx: DatabaseTransaction,
  user: AuthenticatedUser,
  organization: { id: string; timezone: string },
  rawSubscriptionId: string,
  rawBody: unknown,
): Promise<{ paymentId: string; recorded: boolean; metadata?: Record<string, unknown> }> {
  const input = subscriptionInput(() => {
    const subscriptionId = uuid(rawSubscriptionId);
    const body = bodyRecord(rawBody, Object.keys(recordPaymentFields));
    required(body, ['id', 'amountMinor', 'paidOn', 'methodNote']);
    const parsed = validatedFields(body, recordPaymentFields);
    if (!parsed.id || parsed.amountMinor === undefined || !parsed.paidOn || !parsed.methodNote) {
      throw new BadRequestException('Missing required payment field');
    }
    return {
      subscriptionId,
      id: parsed.id,
      amountMinor: parsed.amountMinor,
      paidOn: parsed.paidOn,
      methodNote: parsed.methodNote,
      newEndsOn: parsed.newEndsOn,
      durationMonths: parsed.durationMonths,
    };
  });

  const [existing] = await tx.execute<ExistingPaymentRow>(sql`
    SELECT
      organization_id AS "organizationId",
      subscription_id AS "subscriptionId",
      amount_minor AS "amountMinor",
      to_char(paid_on, 'YYYY-MM-DD') AS "paidOn",
      method_note AS "methodNote"
    FROM private.gym_subscription_payments
    WHERE id = ${input.id}::uuid
  `);
  if (existing) {
    const matches =
      existing.organizationId === organization.id
      && existing.subscriptionId === input.subscriptionId
      && Number(existing.amountMinor) === input.amountMinor
      && existing.paidOn === input.paidOn
      && existing.methodNote === input.methodNote;
    if (!matches) throw subscriptionConflict('PAYMENT_ID_REUSED');
    return { paymentId: input.id, recorded: false };
  }

  const [sub] = await tx.execute<SubscriptionRow>(sql`
    SELECT
      id,
      duration_months AS "durationMonths",
      cancelled_at::text AS "cancelledAt",
      to_char(ends_at AT TIME ZONE ${organization.timezone}, 'YYYY-MM-DD') AS "currentEndsOn",
      to_char(base_ends_at AT TIME ZONE ${organization.timezone}, 'YYYY-MM-DD') AS "baseEndsOn"
    FROM app.gym_subscriptions
    WHERE id = ${input.subscriptionId}::uuid AND organization_id = ${organization.id}::uuid
  `);
  if (!sub) throw new NotFoundException('Subscription not found');
  if (sub.cancelledAt !== null) throw subscriptionConflict('SUBSCRIPTION_CANCELLED');

  let periodStartsOn: string;
  let newEndsOn: string;
  let startedFrom: 'previous_end' | 'payment_date';
  let durationMonths: number;
  let durationDays: number;

  if (input.newEndsOn) {
    const runningEnd = sub.currentEndsOn !== null && input.paidOn <= sub.currentEndsOn ? sub.currentEndsOn : null;
    periodStartsOn = runningEnd ?? input.paidOn;
    startedFrom = runningEnd !== null ? 'previous_end' : 'payment_date';
    newEndsOn = input.newEndsOn;
    if (newEndsOn <= periodStartsOn) throw invalidSubscriptionDates();
    try {
      const inferred = inferPaymentDuration(periodStartsOn, newEndsOn);
      durationMonths = inferred.durationMonths;
      durationDays = inferred.durationDays;
    } catch {
      throw invalidSubscriptionDates();
    }
  } else {
    const months = input.durationMonths ?? sub.durationMonths ?? 1;
    const computed = computePaymentPeriod(sub.currentEndsOn, input.paidOn, months);
    periodStartsOn = computed.periodStartsOn;
    newEndsOn = computed.newEndsOn;
    startedFrom = computed.startedFrom;
    durationMonths = months;
    durationDays = 0;
  }

  const actorLabel = adminActorLabel(user);
  await tx.execute(sql`
    INSERT INTO private.gym_subscription_payments (
      id, organization_id, subscription_id, amount_minor, paid_on, method_note,
      period_starts_on, new_ends_on, duration_months, duration_days, started_from,
      recorded_by_auth_user_id, recorded_by_label
    ) VALUES (
      ${input.id}::uuid, ${organization.id}::uuid, ${input.subscriptionId}::uuid,
      ${input.amountMinor}, ${input.paidOn}::date, ${input.methodNote},
      ${periodStartsOn}::date, ${newEndsOn}::date, ${durationMonths}, ${durationDays}, ${startedFrom},
      ${user.id}::uuid, ${actorLabel}
    )
  `);
  await tx.execute(sql`
    UPDATE app.gym_subscriptions
    SET ends_at = ${newEndsOn}::date::timestamp AT TIME ZONE ${organization.timezone}
    WHERE id = ${input.subscriptionId}::uuid AND organization_id = ${organization.id}::uuid
  `);

  return {
    paymentId: input.id,
    recorded: true,
    metadata: {
      subscriptionId: input.subscriptionId,
      amountMinor: input.amountMinor,
      paidOn: input.paidOn,
      periodStartsOn,
      newEndsOn,
      durationMonths,
      durationDays,
      startedFrom,
    },
  };
}

export async function previewSubscriptionPaymentCancellation(
  tx: DatabaseTransaction,
  organization: { id: string; timezone: string },
  rawPaymentId: string,
) {
  const paymentId = subscriptionInput(() => uuid(rawPaymentId));
  const timeline = await loadCancellationTimeline(tx, organization.id, organization.timezone, paymentId);
  return {
    paymentId,
    alreadyCancelled: timeline.target.cancelledAt !== null,
    hasLaterEvents: timeline.hasLaterEvents,
    currentEndsOn: timeline.target.currentEndsOn,
    proposedEndsOn: timeline.proposedEndsOn,
    timelineVersion: timeline.timelineVersion,
  };
}

export async function cancelSubscriptionPayment(
  tx: DatabaseTransaction,
  user: AuthenticatedUser,
  organization: { id: string; timezone: string },
  rawPaymentId: string,
  rawBody: unknown,
): Promise<{ paymentId: string; cancelled: boolean; metadata?: Record<string, unknown> }> {
  const input = subscriptionInput(() => {
    const paymentId = uuid(rawPaymentId);
    const body = bodyRecord(rawBody, Object.keys(cancelPaymentFields));
    required(body, ['reason']);
    const parsed = validatedFields(body, cancelPaymentFields);
    if (!parsed.reason) throw new BadRequestException('Cancellation reason is required');
    return {
      paymentId,
      reason: parsed.reason,
      expectedTimelineVersion: parsed.expectedTimelineVersion,
      confirmedEndsOn: parsed.confirmedEndsOn,
      correctionReason: parsed.correctionReason,
    };
  });

  const timeline = await loadCancellationTimeline(tx, organization.id, organization.timezone, input.paymentId);
  if (timeline.target.cancelledAt !== null) {
    return { paymentId: input.paymentId, cancelled: false };
  }

  if (timeline.hasLaterEvents) {
    if (!input.expectedTimelineVersion || input.expectedTimelineVersion !== timeline.timelineVersion) {
      throw paymentCancelRecalculationRequired({
        proposedEndsOn: timeline.proposedEndsOn,
        timelineVersion: timeline.timelineVersion,
        hasLaterEvents: true,
      });
    }
  }

  const finalEndsOn =
    timeline.hasLaterEvents && input.confirmedEndsOn !== undefined
      ? input.confirmedEndsOn
      : timeline.proposedEndsOn;
  const actorLabel = adminActorLabel(user);

  if (timeline.hasLaterEvents && finalEndsOn !== timeline.proposedEndsOn) {
    if (finalEndsOn !== null && timeline.proposedEndsOn !== null) {
      const deltaDays = diffCalendarDays(timeline.proposedEndsOn, finalEndsOn);
      if (deltaDays < -3660 || deltaDays > 3660) throw invalidSubscriptionDates();
      if (deltaDays !== 0) {
        const correctionReason = input.correctionReason ?? input.reason;
        await tx.execute(sql`
          INSERT INTO private.gym_subscription_extensions (
            organization_id, subscription_id, days, reason, created_by_auth_user_id, created_by_label
          ) VALUES (
            ${organization.id}::uuid, ${timeline.target.subscriptionId}::uuid,
            ${deltaDays}, ${correctionReason}, ${user.id}::uuid, ${actorLabel}
          )
        `);
      }
    } else if (finalEndsOn !== null) {
      await tx.execute(sql`
        UPDATE app.gym_subscriptions
        SET base_ends_at = ${finalEndsOn}::date::timestamp AT TIME ZONE ${organization.timezone}
        WHERE id = ${timeline.target.subscriptionId}::uuid AND organization_id = ${organization.id}::uuid
      `);
    }
  }

  await tx.execute(sql`
    UPDATE private.gym_subscription_payments
    SET cancelled_at = now(),
      cancelled_by_auth_user_id = ${user.id}::uuid,
      cancelled_by_label = ${actorLabel},
      cancellation_reason = ${input.reason}
    WHERE id = ${input.paymentId}::uuid AND organization_id = ${organization.id}::uuid AND cancelled_at IS NULL
  `);

  const endExpr = finalEndsOn === null
    ? sql`NULL`
    : sql`${finalEndsOn}::date::timestamp AT TIME ZONE ${organization.timezone}`;
  await tx.execute(sql`
    UPDATE app.gym_subscriptions
    SET ends_at = CASE
      WHEN is_trial AND plan_id IS NULL AND ${finalEndsOn}::date = (base_ends_at AT TIME ZONE ${organization.timezone})::date
        THEN base_ends_at
      ELSE ${endExpr}
    END
    WHERE id = ${timeline.target.subscriptionId}::uuid AND organization_id = ${organization.id}::uuid
  `);

  return {
    paymentId: input.paymentId,
    cancelled: true,
    metadata: {
      subscriptionId: timeline.target.subscriptionId,
      reason: input.reason,
      hasLaterEvents: timeline.hasLaterEvents,
      proposedEndsOn: timeline.proposedEndsOn,
      finalEndsOn,
    },
  };
}
