import {
  adminApiErrorMessage, adminFormError, AdminApiError, adminOrganizationPath, contractArray, contractCount, contractFail,
  contractNullableText, contractObject, contractText, contractTimestamp, requestAdminApi, requiredText, trimmed,
  type AdminRequestDependencies,
} from "./admin-client.ts";

const GYMTRACK_PLANS_PATH = "/v1/admin/gymtrack-plans";
const SUBSCRIPTION_STATES = ["trial", "active", "ending_soon", "expired", "scheduled"] as const;

export type GymSubscriptionState = (typeof SUBSCRIPTION_STATES)[number];

export interface GymtrackPlan {
  readonly id: string;
  readonly name: string;
  readonly priceMinor: number;
  readonly durationMonths: number;
  readonly memberLimit: number;
  readonly active: boolean;
}

interface SubscriptionFacts {
  readonly id: string;
  readonly planName: string;
  readonly trial: boolean;
  readonly memberLimit: number | null;
  readonly startsAt: string;
  readonly endsAt: string | null;
}

export interface CurrentGymSubscription extends SubscriptionFacts {
  readonly state: GymSubscriptionState;
}

export interface GymSubscription extends SubscriptionFacts {
  readonly priceMinor: number | null;
  readonly cancelledAt: string | null;
}

export interface GymSubscriptionSection {
  readonly current: CurrentGymSubscription | null;
  readonly items: readonly GymSubscription[];
  readonly plans: readonly GymtrackPlan[];
}

function flag(record: Record<string, unknown>, key: string, context: string): boolean {
  const value = record[key];
  if (typeof value !== "boolean") contractFail(`${context}.${key} must be a boolean.`);
  return value;
}

function optionalCount(record: Record<string, unknown>, key: string, context: string): number | null {
  return record[key] === null ? null : contractCount(record[key], key, context);
}

function optionalTimestamp(record: Record<string, unknown>, key: string, context: string): string | null {
  return contractNullableText(record, key, context) === null ? null : contractTimestamp(record, key, context);
}

function normalizeGymtrackPlan(value: unknown): GymtrackPlan {
  const context = "GymTrack plan";
  const record = contractObject(value, context);
  return {
    id: contractText(record, "id", context),
    name: contractText(record, "name", context),
    priceMinor: contractCount(record.priceMinor, "priceMinor", context),
    durationMonths: contractCount(record.durationMonths, "durationMonths", context),
    memberLimit: contractCount(record.memberLimit, "memberLimit", context),
    active: flag(record, "active", context),
  };
}

function subscriptionFacts(record: Record<string, unknown>, context: string): SubscriptionFacts {
  return {
    id: contractText(record, "id", context),
    planName: contractText(record, "planName", context),
    trial: flag(record, "trial", context),
    memberLimit: optionalCount(record, "memberLimit", context),
    startsAt: contractTimestamp(record, "startsAt", context),
    endsAt: optionalTimestamp(record, "endsAt", context),
  };
}

function currentSubscription(value: unknown): CurrentGymSubscription | null {
  if (value === null) return null;
  const context = "current subscription";
  const record = contractObject(value, context);
  const state = SUBSCRIPTION_STATES.find((known) => known === record.state);
  if (!state) contractFail(`${context} has an unknown state.`);
  return { ...subscriptionFacts(record, context), state };
}

export function normalizeGymSubscriptionSection(value: unknown): GymSubscriptionSection {
  const context = "subscription";
  const record = contractObject(value, context);
  return {
    current: currentSubscription(record.current),
    items: contractArray(record.items, "subscription.items").map((item) => {
      const entry = contractObject(item, context);
      return {
        ...subscriptionFacts(entry, context),
        priceMinor: optionalCount(entry, "priceMinor", context),
        cancelledAt: optionalTimestamp(entry, "cancelledAt", context),
      };
    }),
    plans: contractArray(record.plans, "subscription.plans").map(normalizeGymtrackPlan),
  };
}

const REFUSALS: Readonly<Record<string, string>> = {
  GYMTRACK_PLAN_NAME_TAKEN: "Another plan already has this name. Choose a different name.",
  GYMTRACK_PLAN_INACTIVE: "This plan is not offered any more. Choose another plan.",
  SUBSCRIPTION_OVERLAP:
    "Another subscription covers these dates. Choose other dates, or select the option that ends the current subscription.",
  SUBSCRIPTION_STARTED: "This subscription has already started, so it cannot be removed. Change its end date instead.",
  SUBSCRIPTION_DATES_INVALID: "The end date must be after the start date, and a trial needs an end date.",
  SUBSCRIPTION_ID_REUSED: "This form was already used. Reload the page and check the subscriptions before trying again.",
};

export function subscriptionErrorMessage(error: unknown): string {
  if (!(error instanceof AdminApiError)) return adminApiErrorMessage(error);
  if (error.code === "INVALID_ADMIN_INPUT") return error.message;
  return REFUSALS[error.code ?? ""] ?? adminApiErrorMessage(error);
}

function wholeNumber(value: string | undefined, label: string, max: number): number {
  const text = requiredText(value, label);
  const number = Number(text);
  if (!/^\d+$/.test(text) || number < 1 || number > max) {
    throw adminFormError(`${label} must be a whole number from 1 to ${max}.`);
  }
  return number;
}

export function madToMinor(value: string | undefined): number {
  const match = /^(\d{1,6})(?:[.,](\d{1,2}))?$/.exec(requiredText(value, "Price"));
  if (!match) throw adminFormError("Price must be an amount in MAD, such as 250 or 250.50.");
  return Number(match[1]) * 100 + Number((match[2] ?? "").padEnd(2, "0"));
}

export interface GymtrackPlanInput {
  readonly name?: string;
  readonly price?: string;
  readonly durationMonths?: string;
  readonly memberLimit?: string;
}

export function buildGymtrackPlanBody(input: GymtrackPlanInput) {
  const name = requiredText(input.name, "Plan name");
  if (name.length > 80) throw adminFormError("Plan name must be 80 characters or fewer.");
  return {
    name,
    priceMinor: madToMinor(input.price),
    durationMonths: wholeNumber(input.durationMonths, "Duration", 60),
    memberLimit: wholeNumber(input.memberLimit, "Member limit", 1_000_000),
  };
}

export interface AssignSubscriptionInput {
  readonly id: string;
  readonly planId?: string;
  readonly startsOn?: string;
  readonly endsOn?: string;
  readonly trial: boolean;
  readonly replacesCurrent: boolean;
}

export function buildAssignSubscriptionBody(input: AssignSubscriptionInput) {
  const endsOn = trimmed(input.endsOn);
  if (input.trial && !endsOn) throw adminFormError("End date is required for a trial.");
  return {
    id: input.id,
    planId: requiredText(input.planId, "Plan"),
    startsOn: requiredText(input.startsOn, "Start date"),
    ...(endsOn ? { endsOn } : {}),
    trial: input.trial,
    replacesCurrent: input.replacesCurrent,
  };
}

export async function listGymtrackPlans(deps: AdminRequestDependencies = {}): Promise<GymtrackPlan[]> {
  const body = contractObject(await requestAdminApi<unknown>(GYMTRACK_PLANS_PATH, deps), "GymTrack plans");
  return contractArray(body.items, "GymTrack plans").map(normalizeGymtrackPlan);
}

export async function createGymtrackPlan(input: GymtrackPlanInput, deps: AdminRequestDependencies = {}): Promise<GymtrackPlan> {
  return normalizeGymtrackPlan(await requestAdminApi<unknown>(GYMTRACK_PLANS_PATH, {
    ...deps, method: "POST", body: buildGymtrackPlanBody(input),
  }));
}

export async function updateGymtrackPlan(
  planId: string, input: GymtrackPlanInput & { readonly active: boolean }, deps: AdminRequestDependencies = {},
): Promise<GymtrackPlan> {
  return normalizeGymtrackPlan(await requestAdminApi<unknown>(`${GYMTRACK_PLANS_PATH}/${encodeURIComponent(planId)}`, {
    ...deps, method: "PATCH", body: { ...buildGymtrackPlanBody(input), active: input.active },
  }));
}

function subscriptionsPath(organizationId: string, subscriptionId?: string): string {
  const path = `${adminOrganizationPath(organizationId)}/subscriptions`;
  return subscriptionId === undefined ? path : `${path}/${encodeURIComponent(subscriptionId)}`;
}

export async function assignGymSubscription(
  organizationId: string, input: AssignSubscriptionInput, deps: AdminRequestDependencies = {},
): Promise<GymSubscriptionSection> {
  return normalizeGymSubscriptionSection(await requestAdminApi<unknown>(subscriptionsPath(organizationId), {
    ...deps, method: "POST", body: buildAssignSubscriptionBody(input),
  }));
}

export async function changeGymSubscriptionEnd(
  organizationId: string, subscriptionId: string, endsOn: string | undefined, deps: AdminRequestDependencies = {},
): Promise<GymSubscriptionSection> {
  return normalizeGymSubscriptionSection(await requestAdminApi<unknown>(subscriptionsPath(organizationId, subscriptionId), {
    ...deps, method: "PATCH", body: { endsOn: trimmed(endsOn) || null },
  }));
}

export async function cancelGymSubscription(
  organizationId: string, subscriptionId: string, deps: AdminRequestDependencies = {},
): Promise<GymSubscriptionSection> {
  return normalizeGymSubscriptionSection(await requestAdminApi<unknown>(
    `${subscriptionsPath(organizationId, subscriptionId)}/cancel`, { ...deps, method: "POST" },
  ));
}
