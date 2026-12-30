"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";

import { createCustomerApiRequester, type CustomerApiRequester, type CustomerFailure } from "@/lib/api/customer-api";
import type { MeContextOrganization } from "@/lib/api/me-context";
import { validCalendarDate } from "../../../lib/api/timestamp.ts";
import { normalizePhone } from "../../../lib/phone.ts";
import { canCreateMemberAtSite, INVALID_MEMBER_PHONE_MESSAGE, MEMBER_FULL_NAME_MAX_LENGTH, MEMBER_GONE_UNSAVED_MESSAGE, MEMBER_CREATE_UNCERTAIN_MESSAGE, memberDetailHref, memberFailureMessage, memberResponseValidator, validUuid, type Member } from "./contracts";
import { COVERAGE_UNCERTAIN_MESSAGE, MAX_COVERAGE_BATCH, coverageAssignValidator, coverageFailureMessage, coveragePreviewValidator, parseCoverageSelectionRequest, type CoverageAssignActionResult, type CoverageAssignResult, type CoveragePreview, type CoveragePreviewActionResult, type CoverageSelectionRequest } from "./coverage-batch.ts";
import { MOVE_REASON_LIMIT, MOVE_UNCERTAIN_MESSAGE, moveFailureMessage, type MemberMove, type MemberMoveResult } from "./member-move.ts";
import { ARCHIVE_UNCERTAIN_MESSAGE, archiveFailureMessage, MEMBERSHIP_STILL_RUNNING, type MemberArchiveResult } from "./member-archive.ts";
import {
  MEMBER_LIMIT_REACHED,
  validateArchiveMembersBatch,
  validateMemberLimitAlert,
  validateMemberLimitCandidates,
  type ArchiveMembersBatchResult,
  type MemberLimitAlertResult,
  type MemberLimitCandidatesResult,
} from "./member-limit.ts";
import { registrationReceiptLookup, type RegistrationReceiptLookup, registerCollectBody, registerCollectFields, registerCollectFailureMessage, registerCollectValidator, type RegisterCollectFields, type RegisterCollectResult, type RegistrationDenial } from "./register-contract";
import { confirmedDuplicates, createdOrDuplicateWarning, isDuplicateWarning, type DuplicateWarning, type PossibleDuplicate } from "./possible-duplicates.ts";
import { parseReminder, parseSentReminder, type Reminder, type SentReminder } from "../_components/member-message/last-reminder.ts";
import type { ConfirmRefusal, ConfirmReminderResult } from "../_components/member-message/sent-question.ts";
import { canChangePrice } from "../deadlines/contracts.ts";
import { cashRecovery, type CashRecovery } from "../deadlines/checkout-recovery.ts";
import { withRecordedAtText } from "../deadlines/receipt.ts";
import type { MembershipChanged } from "../_lib/membership-creation.ts";
import type { Membership } from "../memberships/contracts.ts";
import type { ReceiptSummary } from "../deadlines/receipt.ts";

export interface MemberFormState {
  savedHref?: string;
  message: string | null;
  outcomeUnknown?: boolean;
  possibleDuplicates?: PossibleDuplicate[];
  limitReached?: boolean;
}

export type MemberPhoneResult = { ok: true; phone: string | null } | { ok: false; message: string; outcomeUnknown?: true };

export type MemberFormAction = (state: MemberFormState, data: FormData) => Promise<MemberFormState>;

export interface RegisterCollectFormState {
  message: string | null;
  outcomeUnknown?: boolean;
  code?: string;
  recovery?: CashRecovery;
  memberId?: string;
  receipt?: ReceiptSummary;
  unpaid?: { membership: Membership; price: string };
  membershipChanged?: MembershipChanged;
  confirmedChange?: MembershipChanged;
  possibleDuplicates?: PossibleDuplicate[];
  limitReached?: boolean;
}

const REGISTER_UNCERTAIN_MESSAGE =
  "Nous n’avons pas pu confirmer l’inscription et l’encaissement. Réessayez la même opération avec les mêmes informations pour vérifier son résultat, ou vérifiez la liste des membres avant d’encaisser de nouveau.";

const EMPTY_STATE: MemberFormState = { message: null };

const UPDATE_UNCERTAIN_MESSAGE =
  "Nous n’avons pas pu confirmer l’enregistrement du membre. Ouvrez sa fiche avant de réessayer.";

const value = (data: FormData, key: string): string => {
  const entry = data.get(key);
  return typeof entry === "string" ? entry.trim() : "";
};

function fields(data: FormData): { fullName: string; phone: string | null; email: string | null; status: "active" | "inactive" } | null {
  const fullName = value(data, "fullName");
  const status = value(data, "status");
  const phoneValue = value(data, "phone");
  const emailValue = value(data, "email");
  if (!fullName || fullName.length > MEMBER_FULL_NAME_MAX_LENGTH || (status !== "active" && status !== "inactive")) return null;
  return { fullName, phone: phoneValue || null, email: emailValue || null, status };
}

export async function createMemberAction(state: MemberFormState, data: FormData): Promise<MemberFormState> {
  const idempotencyKey = value(data, "idempotencyKey");
  const priorOutcomeUnknown = state?.outcomeUnknown === true;
  if (priorOutcomeUnknown && !idempotencyKey) return state;
  const organizationId = value(data, "organizationId");
  const siteId = value(data, "siteId");
  const payload = fields(data);
  const confirmedDuplicateIds = confirmedDuplicates(data);
  if (!payload || !siteId || !confirmedDuplicateIds || (idempotencyKey && !validUuid(idempotencyKey))) return { message: "Saisissez un nom complet, puis choisissez un site." };

  const result = await createCustomerApiRequester().mutate<Member | DuplicateWarning>({
    path: "/members",
    organizationId,
    method: "POST",
    ...(idempotencyKey ? { idempotencyKey } : {}),
    body: { siteId, ...payload, confirmedDuplicateIds },
    validateResponse: createdOrDuplicateWarning(memberResponseValidator(organizationId)),
  });
  if (!result.ok) {
    if (result.failure === "uncertain-mutation") {
      return { message: MEMBER_CREATE_UNCERTAIN_MESSAGE, outcomeUnknown: true };
    }
    if (!priorOutcomeUnknown && result.code === MEMBER_LIMIT_REACHED) {
      return { ...EMPTY_STATE, limitReached: true };
    }
    const refusal = memberFailureMessage(result.failure, result.code);
    return priorOutcomeUnknown
      ? { message: `${refusal} ${MEMBER_CREATE_UNCERTAIN_MESSAGE}`, outcomeUnknown: true }
      : { ...EMPTY_STATE, message: refusal };
  }
  if (isDuplicateWarning(result.data)) return { message: null, possibleDuplicates: result.data.possibleDuplicates };

  revalidatePath("/dashboard");
  revalidatePath("/dashboard/members");
  const savedHref = memberDetailHref(result.data.id, result.organizationId);
  if (data.get("inDialog") === "true") return { message: null, savedHref };
  redirect(savedHref);
}

export async function lookupRegistrationReceiptAction(
  organizationId: string,
  key: string,
  siteTimeZones?: Record<string, string>,
): Promise<RegistrationReceiptLookup | { status: "unavailable" | "inaccessible" }> {
  const validKey = typeof key === "string" && /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(key);
  if (!validKey) return { status: "unavailable" };
  const result = await createCustomerApiRequester().lookup({
    path: "/members/register-and-collect/receipt",
    organizationId,
    idempotencyKey: key,
    validateResponse: registrationReceiptLookup,
  });
  if (!result.ok) return { status: result.failure === "not-found" ? "inaccessible" : "unavailable" };
  if (result.data.status !== "found") return result.data;
  const { receipt } = result.data;
  return { status: "found", receipt: withRecordedAtText(receipt, siteTimeZones?.[receipt.site.id]) };
}

export async function registerAndCollectAction(state: RegisterCollectFormState, data: FormData): Promise<RegisterCollectFormState> {
  const fields = registerCollectFields(data);
  if (!fields) return { message: "Saisissez les informations du membre, choisissez un site et une formule, puis réessayez." };

  const request = createCustomerApiRequester();
  const result = await request.mutate<RegisterCollectResult | DuplicateWarning>({
    path: "/members/register-and-collect",
    organizationId: fields.organizationId,
    method: "POST",
    idempotencyKey: fields.idempotencyKey,
    body: registerCollectBody(fields),
    validateResponse: createdOrDuplicateWarning(registerCollectValidator(fields.organizationId, fields.payment)),
  });
  if (!result.ok) {
    if (result.failure === "uncertain-mutation") {
      return { message: REGISTER_UNCERTAIN_MESSAGE, outcomeUnknown: true };
    }
    const denial = result.failure === "forbidden"
      ? await registerDenial(request, fields.organizationId, fields)
      : "access";
    if (result.code === MEMBER_LIMIT_REACHED) {
      return { message: null, code: result.code, limitReached: true };
    }
    const recovery = cashRecovery(result);
    return { message: registerCollectFailureMessage(result.failure, result.code, denial),
      ...(result.code ? { code: result.code } : {}), ...(recovery ? { recovery } : {}) };
  }

  if (isDuplicateWarning(result.data)) return { message: null, possibleDuplicates: result.data.possibleDuplicates };
  if (result.data.kind === "changed") return { message: null, membershipChanged: result.data.membershipChanged };

  const saved = result.data;
  const receipt = saved.receipt;
  if (receipt === null) {
    return {
      message: null,
      memberId: saved.member.id,
      unpaid: { membership: saved.membership, price: fields.price ?? "0.00" },
    };
  }
  return {
    message: null,
    memberId: saved.member.id,
    receipt: withRecordedAtText(receipt, value(data, "siteTimeZone:" + fields.siteId)),
  };
}

async function registerDenial(
  request: CustomerApiRequester,
  organizationId: string,
  { siteId, payment, priceChange }: Pick<RegisterCollectFields, "siteId" | "payment" | "priceChange">,
): Promise<RegistrationDenial> {
  const context = await request.getContext();
  if (!context.ok) return "access";
  const organization = context.context.organizations.find((item) => item.id.toLowerCase() === organizationId.toLowerCase());
  if (!organization || !canCreateMemberAtSite(organization, siteId)) return "access";
  if (priceChange && !canChangePrice(organization)) return "price";
  return organization.role === "custom" && payment !== "later" && !registerRoleAllows(organization, true) && registerRoleAllows(organization, false)
    ? "cash"
    : "access";
}

function registerRoleAllows(organization: MeContextOrganization, requiresCollect: boolean): boolean {
  const granted = organization.customRole?.permissions ?? [];
  const required = [
    "members.create", "members.read", "plans.read", "memberships.create",
    "memberships.read", "periods.generate", "periods.read",
    ...(requiresCollect ? ["payments.collect"] : []),
  ];
  return required.every((permission) => granted.includes(permission));
}

function updateFailureMessage(failure: CustomerFailure, code?: string): string {
  return failure === "not-found" ? MEMBER_GONE_UNSAVED_MESSAGE : memberFailureMessage(failure, code);
}

export async function updateMemberAction(state: MemberFormState, data: FormData): Promise<MemberFormState> {
  if (state?.outcomeUnknown) return state;
  const organizationId = value(data, "organizationId");
  const memberId = value(data, "memberId");
  const payload = fields(data);
  if (!memberId) return { message: "Saisissez des informations de membre valides." };
  if (!payload) return { message: "Saisissez un nom complet valide." };

  const updated = await createCustomerApiRequester().mutate<Member>({
    path: `/members/${memberId}`,
    organizationId,
    method: "PATCH",
    body: payload,
    validateResponse: memberResponseValidator(organizationId, memberId),
  });
  if (!updated.ok) {

    if (updated.failure === "uncertain-mutation") {
      return { message: UPDATE_UNCERTAIN_MESSAGE, outcomeUnknown: true };
    }
    return { ...EMPTY_STATE, message: updateFailureMessage(updated.failure, updated.code) };
  }

  const savedHref = memberDetailHref(updated.data.id, updated.organizationId);
  if (data.get("inDialog") === "true") return { message: null, savedHref };
  revalidatePath("/dashboard");
  revalidatePath("/dashboard/members");
  revalidatePath(`/dashboard/members/${memberId}`);
  redirect(savedHref);
}

export async function updateMemberPhoneAction(organizationId: string, memberId: string, phone: string): Promise<MemberPhoneResult> {
  if (typeof phone !== "string" || !normalizePhone(phone)) return { ok: false, message: INVALID_MEMBER_PHONE_MESSAGE };
  if (typeof memberId !== "string" || !validUuid(memberId)) return { ok: false, message: memberFailureMessage("validation") };

  const updated = await createCustomerApiRequester().mutate<Member>({
    path: `/members/${memberId}`,
    organizationId,
    method: "PATCH",
    body: { phone: phone.trim() },
    validateResponse: memberResponseValidator(organizationId, memberId),
  });
  if (!updated.ok) {
    return updated.failure === "uncertain-mutation"
      ? { ok: false, message: UPDATE_UNCERTAIN_MESSAGE, outcomeUnknown: true }
      : { ok: false, message: updateFailureMessage(updated.failure, updated.code) };
  }

  revalidatePath("/dashboard");
  revalidatePath("/dashboard/deadlines");
  revalidatePath("/dashboard/members");
  revalidatePath(`/dashboard/members/${memberId}`);
  return { ok: true, phone: updated.data.phone };
}

export async function moveMemberAction(organizationId: string, memberId: string, key: string, move: MemberMove): Promise<MemberMoveResult> {
  const { fromSiteId, toSiteId, reason } = move;
  const ids = [memberId, key, fromSiteId, toSiteId];
  if (!ids.every((id) => typeof id === "string" && validUuid(id)) || fromSiteId.toLowerCase() === toSiteId.toLowerCase() ||
      typeof reason !== "string" || reason.trim().length > MOVE_REASON_LIMIT) {
    return { ok: false, message: moveFailureMessage("validation") };
  }

  const moved = await createCustomerApiRequester().mutate<Member>({
    path: `/members/${memberId}/site`,
    organizationId,
    method: "POST",
    idempotencyKey: key,
    body: { fromSiteId, toSiteId, reason: reason.trim() || null },
    validateResponse: memberResponseValidator(organizationId, memberId),
  });
  if (!moved.ok) {
    return moved.failure === "uncertain-mutation"
      ? { ok: false, message: MOVE_UNCERTAIN_MESSAGE, outcomeUnknown: true }
      : { ok: false, message: moveFailureMessage(moved.failure, moved.code) };
  }

  revalidateMemberLists(memberId);
  return { ok: true, siteId: moved.data.siteId };
}

function revalidateMemberLists(memberId: string): void {
  revalidatePath("/dashboard");
  revalidatePath("/dashboard/deadlines");
  revalidatePath("/dashboard/members");
  revalidatePath("/dashboard/memberships");
  revalidatePath(`/dashboard/members/${memberId}`);
}

export async function setMemberArchivedAction(
  organizationId: string, memberId: string, key: string,
  change: { archived: true; confirmsRunningMembership: boolean } | { archived: false },
): Promise<MemberArchiveResult> {
  if (![memberId, key].every((id) => typeof id === "string" && validUuid(id)) || typeof change?.archived !== "boolean" ||
      (change.archived && typeof change.confirmsRunningMembership !== "boolean")) {
    return { ok: false, message: archiveFailureMessage("validation") };
  }

  const saved = await createCustomerApiRequester().mutate<Member>({
    path: `/members/${memberId}/${change.archived ? "archive" : "return"}`,
    organizationId,
    method: "POST",
    idempotencyKey: key,
    body: change.archived ? { confirmsRunningMembership: change.confirmsRunningMembership } : {},
    validateResponse: memberResponseValidator(organizationId, memberId),
  });
  if (!saved.ok) {
    if (saved.failure === "uncertain-mutation") return { ok: false, message: ARCHIVE_UNCERTAIN_MESSAGE, outcomeUnknown: true };
    return {
      ok: false, message: archiveFailureMessage(saved.failure, saved.code),
      ...(saved.code === MEMBERSHIP_STILL_RUNNING ? { stillRunning: true as const } : {}),
      ...(saved.code === MEMBER_LIMIT_REACHED ? { limitReached: true as const } : {}),
    };
  }

  revalidateMemberLists(memberId);
  return { ok: true, archived: saved.data.archivedAt !== null };
}

const confirmRefusals: Partial<Record<CustomerFailure, ConfirmRefusal>> = {
  unauthenticated: "session",
  forbidden: "access",
  "not-found": "access",
  "organization-inactive": "inactive",
  "uncertain-mutation": "uncertain",
};

export async function confirmReminderAction(
  organizationId: string, membershipId: string, key: string, reminder: SentReminder,
): Promise<ConfirmReminderResult> {
  const body = parseSentReminder(reminder);
  if (!body || ![membershipId, key].every((id) => typeof id === "string" && validUuid(id))) return { ok: false, reason: "failed" };

  const saved = await createCustomerApiRequester().mutate<Reminder>({
    path: `/membership-deadlines/${membershipId}/reminders`,
    organizationId,
    method: "POST",
    idempotencyKey: key,
    body,
    validateResponse: (value) => {
      const line = parseReminder(value);
      if (line.kind !== body.kind || line.language !== body.language) throw new Error("Wrong reminder");
      return line;
    },
  });
  return saved.ok ? { ok: true } : { ok: false, reason: confirmRefusals[saved.failure] ?? "failed" };
}

export async function loadMemberLimitCandidatesAction(
  organizationId: string,
): Promise<MemberLimitCandidatesResult> {
  if (typeof organizationId !== "string" || !validUuid(organizationId)) {
    return { ok: false, message: memberFailureMessage("validation") };
  }
  const result = await createCustomerApiRequester()({
    path: "/members/limit-candidates",
    organizationId,
    validateResponse: validateMemberLimitCandidates,
  });
  if (!result.ok) {
    return {
      ok: false,
      message: result.failure === "forbidden"
        ? "Seul le propriétaire peut consulter la liste des membres à archiver."
        : memberFailureMessage(result.failure, result.code),
      ...(result.failure === "forbidden" ? { forbidden: true as const } : {}),
    };
  }
  return { ok: true, data: result.data };
}

export async function archiveMembersBatchAction(
  organizationId: string,
  key: string,
  memberIds: string[],
): Promise<ArchiveMembersBatchResult> {
  if (
    typeof organizationId !== "string" || !validUuid(organizationId) ||
    typeof key !== "string" || !validUuid(key) ||
    !Array.isArray(memberIds) || memberIds.length === 0 || memberIds.length > 50 ||
    !memberIds.every((id) => typeof id === "string" && validUuid(id))
  ) {
    return { ok: false, message: memberFailureMessage("validation") };
  }
  const result = await createCustomerApiRequester().mutate({
    path: "/members/archive-batch",
    organizationId,
    method: "POST",
    idempotencyKey: key,
    body: { memberIds },
    validateResponse: validateArchiveMembersBatch,
  });
  if (!result.ok) {
    return { ok: false, message: memberFailureMessage(result.failure, result.code) };
  }
  revalidatePath("/dashboard");
  revalidatePath("/dashboard/deadlines");
  revalidatePath("/dashboard/members");
  revalidatePath("/dashboard/memberships");
  revalidatePath("/dashboard/subscription");
  return { ok: true, ...result.data };
}

export async function previewCoverageBatchAction(
  organizationId: string,
  planId: string,
  endDate: string,
  selection: CoverageSelectionRequest,
): Promise<CoveragePreviewActionResult> {
  if (
    typeof organizationId !== "string" || !validUuid(organizationId) ||
    typeof planId !== "string" || !validUuid(planId) ||
    typeof endDate !== "string" || !validCalendarDate(endDate)
  ) {
    return { ok: false, message: coverageFailureMessage("validation") };
  }
  const parsed = parseCoverageSelectionRequest(selection);
  if (!parsed) return { ok: false, message: coverageFailureMessage("validation") };

  const result = await createCustomerApiRequester().mutate<CoveragePreview>({
    path: "/memberships/coverage-batch/preview",
    organizationId,
    method: "POST",
    body: { planId, endDate, selection: parsed },
    validateResponse: coveragePreviewValidator,
  });
  if (!result.ok) {
    if (result.failure === "uncertain-mutation") {
      return { ok: false, message: "Nous n’avons pas pu vérifier les membres. Réessayez." };
    }
    return {
      ok: false,
      message: coverageFailureMessage(result.failure, result.code),
      ...(result.code ? { code: result.code } : {}),
    };
  }
  return { ok: true, preview: result.data };
}

export async function assignCoverageBatchAction(
  organizationId: string,
  key: string,
  planId: string,
  endDate: string,
  memberIds: string[],
): Promise<CoverageAssignActionResult> {
  if (
    typeof organizationId !== "string" || !validUuid(organizationId) ||
    typeof key !== "string" || !validUuid(key) ||
    typeof planId !== "string" || !validUuid(planId) ||
    typeof endDate !== "string" || !validCalendarDate(endDate) ||
    !Array.isArray(memberIds) || memberIds.length === 0 || memberIds.length > MAX_COVERAGE_BATCH ||
    !memberIds.every((id) => typeof id === "string" && validUuid(id)) ||
    new Set(memberIds).size !== memberIds.length
  ) {
    return { ok: false, message: coverageFailureMessage("validation") };
  }
  const result = await createCustomerApiRequester().mutate<CoverageAssignResult>({
    path: "/memberships/coverage-batch",
    organizationId,
    method: "POST",
    idempotencyKey: key,
    body: { planId, endDate, memberIds },
    validateResponse: coverageAssignValidator,
  });
  if (!result.ok) {
    if (result.failure === "uncertain-mutation") {
      return { ok: false, message: COVERAGE_UNCERTAIN_MESSAGE, outcomeUnknown: true };
    }
    return {
      ok: false,
      message: coverageFailureMessage(result.failure, result.code),
      ...(result.code ? { code: result.code } : {}),
    };
  }
  return { ok: true, result: result.data };
}

export async function notifyOwnerLimitReachedAction(
  organizationId: string,
  siteId: string,
): Promise<MemberLimitAlertResult> {
  if (
    typeof organizationId !== "string" || !validUuid(organizationId) ||
    typeof siteId !== "string" || !validUuid(siteId)
  ) {
    return { ok: false, message: memberFailureMessage("validation") };
  }
  const result = await createCustomerApiRequester().mutate({
    path: "/members/limit-alert",
    organizationId,
    method: "POST",
    body: { siteId },
    validateResponse: validateMemberLimitAlert,
  });
  if (!result.ok) {
    return {
      ok: false,
      message: result.failure === "forbidden"
        ? "Vous n’avez pas l’autorisation de prévenir le propriétaire pour ce site."
        : memberFailureMessage(result.failure, result.code),
    };
  }
  return { ok: true, status: result.data.status };
}
