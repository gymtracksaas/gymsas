import type {
  CreateMember,
  CreateMembershipPlan,
  CreateMembership,
  PatchMember,
  PatchMembershipPlan,
  PatchMembership,
} from '../contracts/requests.js';
import {
  memberStatuses,
  membershipStatuses,
} from '../../database/schema/index.js';

/**
 * Restricted persistence contract for the three customer tables.
 *
 * GYM-39 requires that insert and update types and builders omit every column
 * the runtime role was not granted, including the generated `id` and `createdAt`.
 * Request validation alone cannot guarantee that: Drizzle's `.$inferInsert`
 * still accepts `id`, `createdAt` and `updatedAt` because those columns have
 * defaults, so a service could hand an unrestricted inferred model straight to
 * the driver and rely on the database to reject it.
 *
 * These types and builders are that guarantee. Each is written field by field
 * rather than derived from the table, and each builder copies only its own
 * allowlisted keys, so an extra property on an input object is dropped rather
 * than forwarded. `tsconfig` plus `customer-write.spec.ts` assert that the
 * forbidden and generated columns are not keys of these types at all.
 *
 * Public terminology stays separate from persistence terminology: the API
 * `memberId` is persisted as `customerId` and the API `planId` as
 * `membershipPlanId`, matching the canonical SQL columns.
 */
export type MemberStatus = (typeof memberStatuses)[number];
export type MembershipStatus = (typeof membershipStatuses)[number];

/** Columns granted by `GRANT INSERT (...) ON app.customers`. */
export type MemberInsert = {
  organizationId: string;
  siteId: string;
  firstName: string;
  lastName: string;
  phone: string | null;
  email: string | null;
  status: MemberStatus;
};

/**
 * Columns granted by `GRANT UPDATE (...) ON app.customers`. `updatedAt` is
 * always present because GYM-39 requires the server to set it on every
 * successful PATCH; it is never accepted from a request body.
 */
export type MemberUpdate = {
  firstName?: string;
  lastName?: string;
  phone?: string | null;
  email?: string | null;
  status?: MemberStatus;
  updatedAt: Date;
};

/** Columns granted by `GRANT INSERT (...) ON app.membership_plans`. */
export type MembershipPlanInsert = {
  organizationId: string;
  name: string;
  description: string | null;
  durationMonths: number;
  price: string;
  currency: string;
  isActive: boolean;
};

/** Columns granted by `GRANT UPDATE (...) ON app.membership_plans`. */
export type MembershipPlanUpdate = {
  name?: string;
  description?: string | null;
  durationMonths?: number;
  price?: string;
  currency?: string;
  isActive?: boolean;
  updatedAt: Date;
};

/** Columns granted by `GRANT INSERT (...) ON app.memberships`. */
export type MembershipInsert = {
  organizationId: string;
  siteId: string;
  customerId: string;
  membershipPlanId: string;
  startDate: string;
  endDate: string;
  status: MembershipStatus;
};

/** Columns granted by `GRANT UPDATE (...) ON app.memberships`. */
export type MembershipUpdate = {
  membershipPlanId?: string;
  startDate?: string;
  endDate?: string;
  status?: MembershipStatus;
  updatedAt: Date;
};

/**
 * Copy an optional patch field only when the request actually supplied it, so
 * omission still leaves the stored value unchanged.
 */
function patchField<T>(
  source: Record<string, unknown>,
  key: string,
): Record<string, T> {
  return Object.hasOwn(source, key) ? ({ [key]: source[key] } as Record<string, T>) : {};
}

export function memberInsert(
  organizationId: string,
  input: CreateMember,
): MemberInsert {
  return {
    organizationId,
    siteId: input.siteId,
    firstName: input.firstName,
    lastName: input.lastName,
    phone: input.phone,
    email: input.email,
    status: input.status,
  };
}

export function memberUpdate(patch: PatchMember, now: Date): MemberUpdate {
  return {
    ...patchField<string>(patch, 'firstName'),
    ...patchField<string>(patch, 'lastName'),
    ...patchField<string | null>(patch, 'phone'),
    ...patchField<string | null>(patch, 'email'),
    ...patchField<MemberStatus>(patch, 'status'),
    updatedAt: now,
  };
}

export function membershipPlanInsert(
  organizationId: string,
  input: CreateMembershipPlan,
): MembershipPlanInsert {
  return {
    organizationId,
    name: input.name,
    description: input.description,
    durationMonths: input.durationMonths,
    price: input.price,
    currency: input.currency,
    isActive: input.isActive,
  };
}

export function membershipPlanUpdate(
  patch: PatchMembershipPlan,
  now: Date,
): MembershipPlanUpdate {
  return {
    ...patchField<string>(patch, 'name'),
    ...patchField<string | null>(patch, 'description'),
    ...patchField<number>(patch, 'durationMonths'),
    ...patchField<string>(patch, 'price'),
    ...patchField<string>(patch, 'currency'),
    ...patchField<boolean>(patch, 'isActive'),
    updatedAt: now,
  };
}

export function membershipInsert(
  organizationId: string,
  input: CreateMembership,
): MembershipInsert {
  return {
    organizationId,
    siteId: input.siteId,
    // Public memberId persists as the canonical customer_id column.
    customerId: input.memberId,
    // Public planId persists as membership_plan_id, not a plan_id column.
    membershipPlanId: input.planId,
    startDate: input.startDate,
    endDate: input.endDate,
    status: input.status,
  };
}

export function membershipUpdate(
  patch: PatchMembership,
  now: Date,
): MembershipUpdate {
  return {
    // The public planId is translated to the canonical membership_plan_id key
    // here, so the public name never appears in a persistence shape.
    ...(Object.hasOwn(patch, 'planId') ? { membershipPlanId: patch.planId } : {}),
    ...patchField<string>(patch, 'startDate'),
    ...patchField<string>(patch, 'endDate'),
    ...patchField<MembershipStatus>(patch, 'status'),
    updatedAt: now,
  };
}