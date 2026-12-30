import { BadRequestException, ConflictException } from '@nestjs/common';
import { CustomerDomainError } from '../customer-domain/errors/customer-domain.error.js';
import { pgConstraint } from '../database/unique-violation.js';

const conflictMessages = {
  TRIAL_CHANGED: "Trial changed. Reload the current subscription.",
  GYMTRACK_PLAN_NAME_TAKEN: 'Another GymTrack plan has this name',
  GYMTRACK_PLAN_INACTIVE: 'This GymTrack plan is not offered any more',
  SUBSCRIPTION_OVERLAP: 'Another subscription covers these dates',
  SUBSCRIPTION_STARTED: 'This subscription has already started',
  SUBSCRIPTION_CANCELLED: 'This subscription is cancelled',
  SUBSCRIPTION_ID_REUSED: 'This request was already used for something else',
  PAYMENT_ID_REUSED: 'This payment request was already used for something else',
};

export function subscriptionConflict(code: keyof typeof conflictMessages) {
  return new ConflictException({ statusCode: 409, error: 'Conflict', code, message: conflictMessages[code] });
}

export function paymentCancelRecalculationRequired(details: {
  proposedEndsOn: string | null;
  timelineVersion: string;
  hasLaterEvents: boolean;
}) {
  return new ConflictException({
    statusCode: 409,
    error: 'Conflict',
    code: 'PAYMENT_CANCEL_RECALCULATION_REQUIRED',
    message: 'Another payment or extension exists after this one; confirm the recalculated end date',
    ...details,
  });
}

export function invalidSubscriptionDates() {
  return new BadRequestException({
    statusCode: 400, error: 'Bad Request', code: 'SUBSCRIPTION_DATES_INVALID', message: 'The end must be after the start',
  });
}

export function subscriptionInput<T>(read: () => T): T {
  try {
    return read();
  } catch (error) {
    if (error instanceof CustomerDomainError) throw new BadRequestException('Invalid subscription request');
    throw error;
  }
}

export async function withSubscriptionConflicts<T>(work: Promise<T>): Promise<T> {
  try {
    return await work;
  } catch (error) {
    const constraint = pgConstraint(error);
    if (constraint === 'gymtrack_plans_name_key') throw subscriptionConflict('GYMTRACK_PLAN_NAME_TAKEN');
    if (constraint === 'gym_subscriptions_no_overlap') throw subscriptionConflict('SUBSCRIPTION_OVERLAP');
    if (constraint === 'gym_subscriptions_pkey') throw subscriptionConflict('SUBSCRIPTION_ID_REUSED');
    if (constraint === 'gym_subscription_payments_pkey') throw subscriptionConflict('PAYMENT_ID_REUSED');
    if (
      constraint === 'gym_subscriptions_dates_check'
      || constraint === 'gym_subscriptions_trial_end_check'
      || constraint === 'gym_subscription_payments_period_check'
    ) {
      throw invalidSubscriptionDates();
    }
    throw error;
  }
}
