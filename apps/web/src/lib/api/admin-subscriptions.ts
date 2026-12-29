import {
  adminApiErrorMessage, adminFormError, AdminApiError, adminOrganizationPath, contractArray, contractCount, contractFail,
  contractNullableText, contractObject, contractText, contractTimestamp, requestAdminApi, requiredText, trimmed,
  type AdminRequestDependencies,
} from "./admin-client.ts";

const GYMTRACK_PLANS_PATH = "/v1/admin/gymtrack-plans";
const SUBSCRIPTION_STATES = ["trial", "active", "ending_soon", "expired", "scheduled"] as const;

export type GymSubscriptionState = (typeof SUBSCRIPTION_STATES)[number];
export type GymSubscriptionDirectoryFilter = "trial" | "active" | "ending_soon" | "expired" | "suspended";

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
  readonly convertedOn?: string;
  readonly state: GymSubscriptionState;
}

export interface GymSubscription extends SubscriptionFacts {
  readonly priceMinor: number | null;
  readonly durationMonths?: number | null;
  readonly cancelledAt: string | null;
}

export interface GymSubscriptionPayment {
  readonly id: string;
  readonly subscriptionId: string;
  readonly amountMinor: number;
  readonly paidOn: string;
  readonly methodNote: string;
  readonly periodStartsOn: string;
  readonly newEndsOn: string;
  readonly durationMonths: number;
  readonly durationDays: number;
  readonly startedFrom: "previous_end" | "payment_date";
  readonly recordedByLabel: string;
  readonly recordedAt: string;
  readonly cancelledAt: string | null;
  readonly cancelledByLabel: string | null;
  readonly cancellationReason: string | null;
}

export interface GymSubscriptionExtension {
  readonly trialPrevious?: string | null;
  readonly trialDeadline?: string | null;
  readonly id: string;
  readonly subscriptionId: string;
  readonly days: number;
  readonly reason: string;
  readonly createdByLabel: string;
  readonly createdAt: string;
}

export interface GymSubscriptionSection {
  readonly current: CurrentGymSubscription | null;
  readonly items: readonly GymSubscription[];
  readonly plans: readonly GymtrackPlan[];
  readonly payments: readonly GymSubscriptionPayment[];
  readonly extensions: readonly GymSubscriptionExtension[];
  readonly memberCount: number;
  readonly lastActivityAt: string | null;
}

export interface PaymentCancelPreview {
  readonly paymentId: string;
  readonly alreadyCancelled: boolean;
  readonly hasLaterEvents: boolean;
  readonly currentEndsOn: string | null;
  readonly proposedEndsOn: string | null;
  readonly timelineVersion: string;
}

export interface AdminWhatsappTarget {
  readonly organizationId: string;
  readonly organizationName: string;
  readonly ownerName: string | null;
  readonly phone: string | null;
  readonly timezone: string;
  readonly planName: string | null;
  readonly subscriptionState: GymSubscriptionState | null;
  readonly endsAt: string | null;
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
  if (record[key] === undefined || record[key] === null) return null;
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

export function normalizeCurrentGymSubscription(value: unknown): CurrentGymSubscription | null {
  if (value === null || value === undefined) return null;
  const context = "current subscription";
  const record = contractObject(value, context);
  const state = SUBSCRIPTION_STATES.find((known) => known === record.state);
  if (!state) contractFail(`${context} has an unknown state.`);
  if (record.convertedOn != null) {
    const convertedOn = contractText(record, "convertedOn", context);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(convertedOn)) contractFail("Invalid conversion date");
    return { ...subscriptionFacts(record, context), state, convertedOn };
  }
  return { ...subscriptionFacts(record, context), state };
}

function normalizePayment(value: unknown): GymSubscriptionPayment {
  const context = "subscription payment";
  const record = contractObject(value, context);
  const startedFrom = record.startedFrom;
  if (startedFrom !== "previous_end" && startedFrom !== "payment_date") {
    contractFail(`${context}.startedFrom is invalid.`);
  }
  return {
    id: contractText(record, "id", context),
    subscriptionId: contractText(record, "subscriptionId", context),
    amountMinor: contractCount(record.amountMinor, "amountMinor", context),
    paidOn: contractText(record, "paidOn", context),
    methodNote: contractText(record, "methodNote", context),
    periodStartsOn: contractText(record, "periodStartsOn", context),
    newEndsOn: contractText(record, "newEndsOn", context),
    durationMonths: contractCount(record.durationMonths, "durationMonths", context),
    durationDays: contractCount(record.durationDays, "durationDays", context),
    startedFrom,
    recordedByLabel: contractText(record, "recordedByLabel", context),
    recordedAt: contractTimestamp(record, "recordedAt", context),
    cancelledAt: optionalTimestamp(record, "cancelledAt", context),
    cancelledByLabel: contractNullableText(record, "cancelledByLabel", context),
    cancellationReason: contractNullableText(record, "cancellationReason", context),
  };
}

function normalizeExtension(value: unknown): GymSubscriptionExtension {
  const context = "subscription extension";
  const record = contractObject(value, context);
  const days = record.days;
  if (typeof days !== "number" || !Number.isInteger(days)) contractFail(`${context}.days must be an integer.`);
  return {
    id: contractText(record, "id", context),
    subscriptionId: contractText(record, "subscriptionId", context),
    days,
    reason: contractText(record, "reason", context),
    trialPrevious: record.trialPrevious == null ? null : contractTimestamp(record, "trialPrevious", context),
    trialDeadline: record.trialDeadline == null ? null : contractTimestamp(record, "trialDeadline", context),
    createdByLabel: contractText(record, "createdByLabel", context),
    createdAt: contractTimestamp(record, "createdAt", context),
  };
}

export function normalizeGymSubscriptionSection(value: unknown): GymSubscriptionSection {
  const context = "subscription";
  const record = contractObject(value, context);
  const rawPayments = record.payments === undefined ? [] : contractArray(record.payments, "subscription.payments");
  const rawExtensions = record.extensions === undefined ? [] : contractArray(record.extensions, "subscription.extensions");
  return {
    current: normalizeCurrentGymSubscription(record.current),
    items: contractArray(record.items, "subscription.items").map((item) => {
      const entry = contractObject(item, context);
      return {
        ...subscriptionFacts(entry, context),
        priceMinor: optionalCount(entry, "priceMinor", context),
        durationMonths: entry.durationMonths === undefined ? null : optionalCount(entry, "durationMonths", context),
        cancelledAt: optionalTimestamp(entry, "cancelledAt", context),
      };
    }),
    plans: contractArray(record.plans, "subscription.plans").map(normalizeGymtrackPlan),
    payments: rawPayments.map(normalizePayment),
    extensions: rawExtensions.map(normalizeExtension),
    memberCount: record.memberCount === undefined ? 0 : contractCount(record.memberCount, "memberCount", context),
    lastActivityAt: optionalTimestamp(record, "lastActivityAt", context),
  };
}

function normalizeCancelPreview(value: unknown): PaymentCancelPreview {
  const context = "payment cancel preview";
  const record = contractObject(value, context);
  return {
    paymentId: contractText(record, "paymentId", context),
    alreadyCancelled: flag(record, "alreadyCancelled", context),
    hasLaterEvents: flag(record, "hasLaterEvents", context),
    currentEndsOn: contractNullableText(record, "currentEndsOn", context),
    proposedEndsOn: contractNullableText(record, "proposedEndsOn", context),
    timelineVersion: contractText(record, "timelineVersion", context),
  };
}

function normalizeWhatsappTarget(value: unknown): AdminWhatsappTarget {
  const context = "whatsapp target";
  const record = contractObject(value, context);
  const rawState = record.subscriptionState;
  const subscriptionState =
    rawState === null || rawState === undefined
      ? null
      : SUBSCRIPTION_STATES.find((known) => known === rawState) ?? contractFail(`${context}.subscriptionState is invalid.`);
  return {
    organizationId: contractText(record, "organizationId", context),
    organizationName: contractText(record, "organizationName", context),
    ownerName: contractNullableText(record, "ownerName", context),
    phone: contractNullableText(record, "phone", context),
    timezone: contractText(record, "timezone", context),
    planName: contractNullableText(record, "planName", context),
    subscriptionState,
    endsAt: optionalTimestamp(record, "endsAt", context),
  };
}

const REFUSALS: Readonly<Record<string, string>> = {
  GYMTRACK_PLAN_NAME_TAKEN: "Another plan already has this name. Choose a different name.",
  GYMTRACK_PLAN_INACTIVE: "This plan is not offered any more. Choose another plan.",
  SUBSCRIPTION_OVERLAP:
    "Another subscription covers these dates. Choose other dates, or select the option that ends the current subscription.",
  SUBSCRIPTION_STARTED: "This subscription has already started, so it cannot be removed. Change its end date instead.",
  SUBSCRIPTION_CANCELLED: "This subscription is cancelled, so payments cannot be recorded on it.",
  SUBSCRIPTION_DATES_INVALID: "The end date must be after the start date, and a trial needs an end date.",
  SUBSCRIPTION_ID_REUSED: "This form was already used. Reload the page and check the subscriptions before trying again.",
  PAYMENT_ID_REUSED: "This payment form was already submitted. Reload the page and check the payment history.",
  PAYMENT_CANCEL_RECALCULATION_REQUIRED:
    "Another payment or extension changed the end date. Review the recalculated end date and confirm again.",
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

export function madToMinor(value: string | undefined, label = "Price"): number {
  const match = /^(\d{1,6})(?:[.,](\d{1,2}))?$/.exec(requiredText(value, label));
  if (!match) throw adminFormError(`${label} must be an amount in MAD, such as 250 or 250.50.`);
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

export interface RecordSubscriptionPaymentInput {
  readonly id: string;
  readonly amount?: string;
  readonly paidOn?: string;
  readonly methodNote?: string;
  readonly newEndsOn?: string;
}

export function buildRecordPaymentBody(input: RecordSubscriptionPaymentInput) {
  const methodNote = requiredText(input.methodNote, "Method note");
  if (methodNote.length > 200) throw adminFormError("Method note must be 200 characters or fewer.");
  const newEndsOn = trimmed(input.newEndsOn);
  return {
    id: input.id,
    amountMinor: madToMinor(input.amount, "Amount"),
    paidOn: requiredText(input.paidOn, "Payment date"),
    methodNote,
    ...(newEndsOn ? { newEndsOn } : {}),
  };
}

export interface CancelSubscriptionPaymentInput {
  readonly reason?: string;
  readonly expectedTimelineVersion?: string;
  readonly confirmedEndsOn?: string | null;
  readonly correctionReason?: string;
}

export function buildCancelPaymentBody(input: CancelSubscriptionPaymentInput) {
  const reason = requiredText(input.reason, "Reason");
  if (reason.length > 300) throw adminFormError("Reason must be 300 characters or fewer.");
  const correctionReason = trimmed(input.correctionReason);
  if (correctionReason.length > 300) throw adminFormError("Correction reason must be 300 characters or fewer.");
  return {
    reason,
    ...(input.expectedTimelineVersion ? { expectedTimelineVersion: input.expectedTimelineVersion } : {}),
    ...(input.confirmedEndsOn !== undefined ? { confirmedEndsOn: input.confirmedEndsOn || null } : {}),
    ...(correctionReason ? { correctionReason } : {}),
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
  organizationId: string, subscriptionId: string, endsOn: string | undefined | { days: number; reason: string; expectedEndsAt: string }, deps: AdminRequestDependencies = {},
): Promise<GymSubscriptionSection> {
  return normalizeGymSubscriptionSection(await requestAdminApi<unknown>(subscriptionsPath(organizationId, subscriptionId), {
    ...deps, method: "PATCH", body: typeof endsOn === "object" ? endsOn : { endsOn: trimmed(endsOn) || null },
  }));
}

export async function cancelGymSubscription(
  organizationId: string, subscriptionId: string, deps: AdminRequestDependencies = {},
): Promise<GymSubscriptionSection> {
  return normalizeGymSubscriptionSection(await requestAdminApi<unknown>(
    `${subscriptionsPath(organizationId, subscriptionId)}/cancel`, { ...deps, method: "POST" },
  ));
}

export async function recordGymSubscriptionPayment(
  organizationId: string,
  subscriptionId: string,
  input: RecordSubscriptionPaymentInput,
  deps: AdminRequestDependencies = {},
): Promise<GymSubscriptionSection> {
  return normalizeGymSubscriptionSection(await requestAdminApi<unknown>(
    `${subscriptionsPath(organizationId, subscriptionId)}/payments`,
    { ...deps, method: "POST", body: buildRecordPaymentBody(input) },
  ));
}

export async function previewCancelGymSubscriptionPayment(
  organizationId: string,
  paymentId: string,
  deps: AdminRequestDependencies = {},
): Promise<PaymentCancelPreview> {
  return normalizeCancelPreview(await requestAdminApi<unknown>(
    `${subscriptionsPath(organizationId)}/payments/${encodeURIComponent(paymentId)}/cancel-preview`,
    deps,
  ));
}

export async function cancelGymSubscriptionPayment(
  organizationId: string,
  paymentId: string,
  input: CancelSubscriptionPaymentInput,
  deps: AdminRequestDependencies = {},
): Promise<GymSubscriptionSection> {
  return normalizeGymSubscriptionSection(await requestAdminApi<unknown>(
    `${subscriptionsPath(organizationId)}/payments/${encodeURIComponent(paymentId)}/cancel`,
    { ...deps, method: "POST", body: buildCancelPaymentBody(input) },
  ));
}

export async function checkAdminWhatsappTarget(
  organizationId: string,
  deps: AdminRequestDependencies = {},
): Promise<AdminWhatsappTarget> {
  return normalizeWhatsappTarget(await requestAdminApi<unknown>(
    `${subscriptionsPath(organizationId)}/whatsapp-check`,
    { ...deps, method: "POST" },
  ));
}
