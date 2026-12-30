import { postedInsurance, type InsuranceFields } from "../_lib/insurance-confirmation.ts";
import { validCalendarDate, validTimestamp } from "../../../lib/api/timestamp.ts";
import type { CustomerFailure, ResponseValidator } from "@/lib/api/customer-api";
import type { MeContextOrganization } from "@/lib/api/me-context";
import { customGrantedPermissions } from "../members/contracts.ts";
import { offersField, postedOffer, type PlanOffer } from "../_lib/offers.ts";
import { postedPriceChange, type PriceChange } from "../_lib/price-change.ts";
import { isQuoteVersion, quoteField, type Quote } from "../_lib/quote.ts";

const MEMBERSHIP_STATUSES = ["active", "expired", "cancelled", "suspended"] as const;
export type MembershipStatus = typeof MEMBERSHIP_STATUSES[number];
const isMembershipStatus = (value: string): value is MembershipStatus =>
  (MEMBERSHIP_STATUSES as readonly string[]).includes(value);

export interface Membership {
  id: string;
  organizationId: string;
  siteId: string;
  memberId: string;
  planId: string;
  startDate: string;
  endDate: string;
  status: MembershipStatus;
  createdAt: string;
  updatedAt: string;
}

export type MembershipMutationExpectation = Omit<Membership, "id" | "createdAt" | "updatedAt"> & { id?: string };

export interface Member {
  id: string;
  organizationId: string;
  siteId: string;
  firstName: string;
  lastName: string;
  status: "active" | "inactive";
}

export interface Plan {
  id: string;
  organizationId: string;
  name: string;
  price: string;
  currency: string;
  durationMonths: number;
  isActive: boolean;
  quote?: Quote;
  offers?: PlanOffer[];
}

export type MembershipMemberSummary = Pick<
  Member,
  "id" | "organizationId" | "siteId" | "firstName" | "lastName"
>;

export type MembershipPlanSummary = Pick<
  Plan,
  "id" | "organizationId" | "name" | "price" | "currency" | "durationMonths"
>;

export type MembershipMemberRelation =
  | ({ access: "granted" } & MembershipMemberSummary)
  | { access: "denied" }
  | { access: "missing" };

export type MembershipPlanRelation =
  | ({ access: "granted" } & MembershipPlanSummary)
  | { access: "denied" }
  | { access: "missing" };

export interface MembershipRelations {
  member: MembershipMemberRelation;
  plan: MembershipPlanRelation;
}

export interface Page<T> {
  items: T[];
  limit: number;
  offset: number;
  hasMore: boolean;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const record = (value: unknown): Record<string, unknown> => {
  if (typeof value !== "object" || value === null || Array.isArray(value)) throw new Error("Invalid resource");
  return value as Record<string, unknown>;
};
const uuid = (value: unknown): value is string => typeof value === "string" && UUID.test(value);
const text = (value: unknown): value is string => typeof value === "string";

export const validateMembership: ResponseValidator<Membership> = (value) => {
  const item = record(value);
  if (!uuid(item.id) || !uuid(item.organizationId) || !uuid(item.siteId) || !uuid(item.memberId) || !uuid(item.planId) ||
      !validCalendarDate(item.startDate) || !validCalendarDate(item.endDate) || item.endDate < item.startDate ||
      !MEMBERSHIP_STATUSES.includes(item.status as MembershipStatus) || !validTimestamp(item.createdAt) || !validTimestamp(item.updatedAt)) {
    throw new Error("Invalid membership");
  }
  return {
    id: item.id, organizationId: item.organizationId, siteId: item.siteId, memberId: item.memberId, planId: item.planId,
    startDate: item.startDate, endDate: item.endDate, status: item.status as MembershipStatus,
    createdAt: item.createdAt, updatedAt: item.updatedAt,
  };
};

function membershipMemberRelation(value: unknown): MembershipMemberRelation {
  const item = record(value);
  if (item.access === "denied" || item.access === "missing") return { access: item.access };
  if (item.access !== "granted" || !uuid(item.id) || !uuid(item.organizationId) || !uuid(item.siteId) ||
      !text(item.firstName) || !text(item.lastName)) {
    throw new Error("Invalid membership member relation");
  }
  return {
    access: "granted",
    id: item.id,
    organizationId: item.organizationId,
    siteId: item.siteId,
    firstName: item.firstName,
    lastName: item.lastName,
  };
}

function membershipPlanRelation(value: unknown): MembershipPlanRelation {
  const item = record(value);
  if (item.access === "denied" || item.access === "missing") return { access: item.access };
  if (item.access !== "granted" || !uuid(item.id) || !uuid(item.organizationId) || !text(item.name) ||
      !text(item.price) || !/^(0|[1-9]\d{0,9})\.\d{2}$/.test(item.price) || !text(item.currency) ||
      !/^[A-Z]{3}$/.test(item.currency) || !Number.isInteger(item.durationMonths) || (item.durationMonths as number) < 1) {
    throw new Error("Invalid membership plan relation");
  }
  return {
    access: "granted",
    id: item.id,
    organizationId: item.organizationId,
    name: item.name,
    price: item.price,
    currency: item.currency,
    durationMonths: item.durationMonths as number,
  };
}

export function validateMembershipDetailRelations(value: unknown): MembershipRelations {
  const item = record(value);
  return {
    member: membershipMemberRelation(item.member),
    plan: membershipPlanRelation(item.plan),
  };
}

function page<T>(value: unknown, validateItem: ResponseValidator<T>, expected: { limit: number; offset: number }): Page<T> {
  const result = record(value);
  if (!Array.isArray(result.items) || result.items.length > expected.limit || result.limit !== expected.limit || result.offset !== expected.offset || typeof result.hasMore !== "boolean") {
    throw new Error("Invalid page");
  }
  return { items: result.items.map(validateItem), limit: result.limit, offset: result.offset, hasMore: result.hasMore };
}

export const validateMembershipPage = (value: unknown, expected: { limit: number; offset: number }): Page<Membership> => page(value, validateMembership, expected);

export const validatePlan: ResponseValidator<Plan> = (value) => {
  const item = record(value);
  if (!uuid(item.id) || !uuid(item.organizationId) || !text(item.name) || !text(item.price) || !/^(0|[1-9]\d{0,9})\.\d{2}$/.test(item.price) ||
      !text(item.currency) || !/^[A-Z]{3}$/.test(item.currency) || !Number.isInteger(item.durationMonths) || (item.durationMonths as number) < 1 || typeof item.isActive !== "boolean") throw new Error("Invalid plan");
  return { id: item.id, organizationId: item.organizationId, name: item.name, price: item.price, currency: item.currency, durationMonths: item.durationMonths as number, isActive: item.isActive, ...quoteField(item.quote), ...offersField(item.offers) };
};

export const validatePlanPage = (value: unknown, expected: { limit: number; offset: number }): Page<Plan> => page(value, validatePlan, expected);

export function validUuid(value: string | undefined): value is string {
  return value !== undefined && UUID.test(value);
}

export { canReadMemberships } from "../_lib/page-access.ts";

/**
 * Whether the selected organization's context permits Membership creation.
 *
 * Legacy Owner/Manager staff keep their existing presentation rule (an active
 * organization with at least one authorized site). A custom role additionally
 * needs the effective `memberships.create` grant plus every co-grant the API
 * requires for the same operation: the `memberships.read` echo co-grant and
 * the cross-resource `members.read` and `plans.read` co-grants the create
 * reads its Member and Plan through. A role missing any of them is offered no
 * control and no form.
 */
export function canCreateMembership(organization: MeContextOrganization): boolean {
  if (organization.status !== "active" || organization.sites.length === 0) {
    return false;
  }
  if (organization.role !== "custom") return true;
  return customRoleHolds(organization, [
    "memberships.create",
    "memberships.read",
    "periods.generate",
    "periods.read",
    "members.read",
    "plans.read",
  ]);
}

export function canRecordMembershipWithCollect(organization: MeContextOrganization): boolean {
  if (!canCreateMembership(organization)) return false;
  if (organization.role !== "custom") return true;
  return customRoleHolds(organization, ["payments.collect"]);
}

/**
 * Whether the selected organization's context permits Membership creation at
 * one site. Same rule as `canCreateMembership`, bound to the requested site.
 */
export function canCreateMembershipAtSite(
  organization: MeContextOrganization,
  siteId: string,
): boolean {
  return canCreateMembership(organization) && siteAssigned(organization, siteId);
}

/**
 * Whether the selected organization's context permits editing a membership.
 *
 * Legacy Owner/Manager staff keep their existing presentation rule. A custom
 * role additionally needs the effective `memberships.update` grant and the
 * `memberships.read` echo co-grant — the same two grants the API requires on
 * `PATCH /memberships/:membershipId`.
 *
 * `plans.read` is deliberately NOT required here: the API requires it only when
 * the request names a plan, and the web never names a plan it may not change
 * (see `canChangeMembershipPlan`). Requiring it unconditionally would block a
 * role that the API accepts from the entire edit surface.
 */
export function canUpdateMembership(organization: MeContextOrganization): boolean {
  if (organization.status !== "active" || organization.sites.length === 0) {
    return false;
  }
  if (organization.role !== "custom") return true;
  return customRoleHolds(organization, [
    "memberships.update",
    "memberships.read",
  ]);
}

/**
 * Whether the plan of an existing membership may be changed by this caller.
 *
 * The API refuses a plan correction for an organization-defined custom role
 * whatever it holds: such a caller cannot observe the membership's billing
 * coverage, so the correction is refused uniformly (GYM-93 owns the period
 * branch that would make it answerable). The plan field is therefore
 * read-only for a custom role, and the web never submits a changed plan for
 * one. Legacy Owner/Manager staff keep their existing rule.
 *
 * This predicate duplicates a server rule on purpose: the repository has no
 * shared package, so the web cannot import the API's decision. The
 * authoritative rule is the API's `canObserveMembershipCoverage` in
 * `apps/api/src/memberships/memberships-write.service.ts`, which denies a
 * custom role any agreement correction. GYM-93 owns the custom-role branch on
 * `app.membership_periods`; when that branch lands, the coverage becomes
 * observable for a custom role and this predicate must be revisited with the
 * server rule it mirrors.
 */
export function canChangeMembershipPlan(organization: MeContextOrganization): boolean {
  if (organization.status !== "active" || organization.sites.length === 0) {
    return false;
  }
  return organization.role !== "custom";
}

/**
 * Whether the selected organization's context permits editing the membership
 * at a site. Same rule as `canUpdateMembership`, bound to the membership's
 * site.
 */
export function canUpdateMembershipAtSite(
  organization: MeContextOrganization,
  siteId: string,
): boolean {
  return canUpdateMembership(organization) && siteAssigned(organization, siteId);
}

/**
 * Whether the caller may filter memberships by member.
 *
 * The API resolves the filtered Member through the Member policies, so a
 * custom role needs `members.read` for the filter to be answerable at all.
 */
export function canFilterMembershipsByMember(
  organization: MeContextOrganization,
): boolean {
  if (organization.role !== "custom") return true;
  return customRoleHolds(organization, ["members.read"]);
}

/**
 * The wording for a Membership read by member that the caller's role cannot
 * make.
 *
 * The API resolves the filtered Member through the Member policies, so the
 * `members.read` co-grant decides that read. The list page hides the filter
 * with the same words, so the page and the refusal never disagree about the
 * reason.
 */
export const MEMBERSHIP_MEMBER_FILTER_UNAVAILABLE =
  "Votre rôle ne permet pas de voir les membres : vous ne pouvez donc pas filtrer les abonnements par membre.";

/**
 * Whether a custom role holds every listed catalogue key.
 *
 * The keys come from the live `customRole` block of `GET /v1/me/context`,
 * which the API already intersects with this deployment's activated actions,
 * so a stored-but-disabled grant never reaches the browser. Presentation only:
 * the API enforces the same rule live on every request.
 */
function customRoleHolds(
  organization: MeContextOrganization,
  permissions: readonly string[],
): boolean {
  if (organization.role !== "custom") return false;
  const granted = customGrantedPermissions(organization);
  return permissions.every((permission) => granted.includes(permission));
}

/**
 * The Membership write capabilities a write refusal can be about.
 *
 * A read refusal is decided by other rules — a read that names a member is
 * refused for the member read — so it has no place in the write refusal
 * order.
 */
export type MembershipWriteCapability = "create" | "update";

/**
 * Whether the caller's role holds every grant the capability requires.
 *
 * The API checks the grants first in its refusal order, so this answer alone
 * decides between "the role lacks a grant" and "the role would otherwise have
 * been allowed". A custom role is governed by the granted catalogue keys; a
 * legacy Owner/Manager holds them implicitly, because the legacy branch of
 * the server's check reads no catalogue key.
 *
 * The organization state and the site scope are not part of this answer: the
 * server checks them after the grants.
 */
function roleHoldsMembershipGrants(
  organization: MeContextOrganization,
  capability: MembershipWriteCapability,
): boolean {
  if (organization.role !== "custom") return true;
  return customRoleHolds(organization, membershipCapabilityGrants[capability]);
}

function siteAssigned(organization: MeContextOrganization, siteId: string): boolean {
  return organization.sites.some(
    (site) => site.id.toLowerCase() === siteId.toLowerCase(),
  );
}

export function canDisplayMembershipSite(organization: MeContextOrganization, siteId: string): boolean {
  return (organization.status === "suspended" && organization.role !== "owner") ||
    organization.sites.some((site) => site.id.toLowerCase() === siteId.toLowerCase());
}

/**
 * Whether a Member response is the Membership's own Member.
 *
 * Each successful relation is validated on its OWN. A Member that is not the
 * Membership's Member, or that belongs to another organization or another
 * site, is a contract error even when the Plan was denied or is missing.
 */
function membershipMemberMatches(membership: Membership, member: Pick<Member, "id" | "organizationId" | "siteId">): boolean {
  return member.id.toLowerCase() === membership.memberId.toLowerCase() &&
    member.organizationId.toLowerCase() === membership.organizationId.toLowerCase() &&
    member.siteId.toLowerCase() === membership.siteId.toLowerCase();
}

/**
 * Whether a Plan response is the Membership's own Plan.
 *
 * Validated on its own, for the same reason as the Member: a Plan that is not
 * the Membership's Plan, or that belongs to another organization, is a
 * contract error even when the Member was denied or is missing.
 */
function membershipPlanMatches(membership: Membership, plan: Pick<Plan, "id" | "organizationId">): boolean {
  return plan.id.toLowerCase() === membership.planId.toLowerCase() &&
    plan.organizationId.toLowerCase() === membership.organizationId.toLowerCase();
}

/** One dependent relation of a Membership, as the page received it. */
export type MembershipRelationResult<T> =
  | { ok: true; data: T }
  | { ok: false; failure: CustomerFailure };

/**
 * The decision the Membership detail page takes about its two relations.
 *
 * - "ok": both relations are usable. A denied or missing relation keeps the
 *   page usable, and the OTHER relation is still validated on its own.
 * - "failed": a relation failed in a way the page cannot present - an outage
 *   or a malformed answer. The page fails, so an outage never looks like a
 *   missing relation.
 * - "contract-error": the Membership does not belong to the selected
 *   organization, or a successful relation is not the Membership's own
 *   relation.
 */
export type MembershipRelationsVerdict =
  | { kind: "ok" }
  | { kind: "failed"; failure: CustomerFailure }
  | { kind: "contract-error" };

export function membershipRelationsVerdict<
  M extends Pick<Member, "id" | "organizationId" | "siteId">,
  P extends Pick<Plan, "id" | "organizationId">,
>(input: {
  membership: Membership;
  member: MembershipRelationResult<M>;
  plan: MembershipRelationResult<P>;
  organizationId: string;
}): MembershipRelationsVerdict {
  const { membership, member, plan, organizationId } = input;
  // The Membership must belong to the organization that was selected: the
  // header names a scope, it does not grant it.
  if (membership.organizationId.toLowerCase() !== organizationId.toLowerCase()) {
    return { kind: "contract-error" };
  }
  if (!member.ok && membershipRelationOutcome(member.failure) === "failed") {
    return { kind: "failed", failure: member.failure };
  }
  if (!plan.ok && membershipRelationOutcome(plan.failure) === "failed") {
    return { kind: "failed", failure: plan.failure };
  }
  if (member.ok && !membershipMemberMatches(membership, member.data)) {
    return { kind: "contract-error" };
  }
  if (plan.ok && !membershipPlanMatches(membership, plan.data)) {
    return { kind: "contract-error" };
  }
  return { kind: "ok" };
}

export function membershipMutationMatches(membership: Membership, expected: MembershipMutationExpectation): boolean {
  return (!expected.id || membership.id.toLowerCase() === expected.id.toLowerCase()) &&
    membership.organizationId.toLowerCase() === expected.organizationId.toLowerCase() &&
    membership.siteId.toLowerCase() === expected.siteId.toLowerCase() &&
    membership.memberId.toLowerCase() === expected.memberId.toLowerCase() &&
    membership.planId.toLowerCase() === expected.planId.toLowerCase() &&
    membership.startDate === expected.startDate && membership.endDate === expected.endDate && membership.status === expected.status;
}

export function membershipPlanOptions(plans: Plan[], currentPlanId: string): Plan[] {
  return plans.filter((plan) => plan.isActive || plan.id.toLowerCase() === currentPlanId.toLowerCase());
}

export interface MembershipCreationFields extends InsuranceFields {
  planId: string;
  startDate: string;
  endDate: string;
  price: string;
  payment: "cash" | "later";
  pin: string | null;
  memberId: string;
  quoteVersion?: string;
  priceChange?: PriceChange;
  offerId?: string;
}

export function membershipCreationFields(data: FormData): MembershipCreationFields | null {
  const value = (key: string): string => {
    const item = data.get(key);
    return typeof item === "string" ? item.trim() : "";
  };
  const memberId = value("memberId");
  const planId = value("planId");
  const startDate = value("startDate");
  const endDate = value("endDate");
  const price = value("price");
  const payment = value("payment");
  const pin = value("pin");
  if (!uuid(memberId) || !uuid(planId) || !validCalendarDate(startDate) || !validCalendarDate(endDate) || endDate < startDate ||
      !/^(0|[1-9]\d{0,9})\.\d{2}$/.test(price) || (payment !== "cash" && payment !== "later")) return null;
  if (pin && !/^[0-9]{4}$/.test(pin)) return null;
  const insurance = postedInsurance(data);
  if (insurance === null || (payment === "later" && pin && insurance.includeInsurance !== true && !insurance.feeSelections?.length)) return null;
  const quoteVersion = value("quoteVersion");
  if (quoteVersion && !isQuoteVersion(quoteVersion)) return null;
  const priceChange = postedPriceChange(data, payment);
  if (priceChange === null) return null;
  const offerId = postedOffer(data);
  if (offerId === null) return null;
  return {
    planId, startDate, endDate, price, payment, pin: (payment === "cash" || insurance.includeInsurance === true || !!insurance.feeSelections?.length) && pin ? pin : null, memberId,
    ...insurance,
    ...(quoteVersion ? { quoteVersion } : {}),
    ...(priceChange ? { priceChange } : {}),
    ...(offerId ? { offerId } : {}),
  };
}

/** The fields the membership form submits. */
export interface MembershipFormFields {
  planId: string;
  startDate: string;
  endDate: string;
  status: MembershipStatus;
}

/**
 * The submitted membership fields, or null when the form is incomplete.
 *
 * The submitted values are untrusted: they are trimmed, the dates must be real
 * calendar dates in a valid range, and the status must be a known one. The
 * plan and the dates of a locked (agreement-fixed) form are submitted with
 * their recorded values, which the update body then compares with the record
 * so an unchanged agreement is never sent as a change.
 */
export function membershipFormFields(data: FormData): MembershipFormFields | null {
  const value = (key: string): string => {
    const item = data.get(key);
    return typeof item === "string" ? item.trim() : "";
  };
  const status = value("status");
  const planId = value("planId");
  const startDate = value("startDate");
  const endDate = value("endDate");
  if (!planId || !validCalendarDate(startDate) || !validCalendarDate(endDate) || endDate < startDate ||
      !isMembershipStatus(status)) return null;
  return { planId, startDate, endDate, status };
}

/**
 * The PATCH body for a membership update.
 *
 * The plan is sent only when it changes. The API requires `plans.read` for a
 * request that names a plan, so a caller that may not change the plan must not
 * be asked for that grant — and the agreement guard compares the submitted
 * dates with the recorded ones, so unchanged dates are not a change. A form
 * that submits the recorded plan and the recorded dates therefore produces a
 * body the API reads as a status-only change.
 */
export function membershipUpdateBody(
  current: Pick<Membership, "planId" | "startDate" | "endDate">,
  fields: MembershipFormFields,
): { planId?: string; startDate: string; endDate: string; status: MembershipStatus } {
  return {
    ...(fields.planId.toLowerCase() !== current.planId.toLowerCase() ? { planId: fields.planId } : {}),
    startDate: fields.startDate,
    endDate: fields.endDate,
    status: fields.status,
  };
}

/**
 * The Membership capability a surface exercises, and the catalogue keys the API
 * requires for it. Mirrors the API's own checks so the web never claims a
 * capability the API would refuse, and never refuses one it would accept.
 */
export type MembershipCapability = "read" | "create" | "update";

const membershipCapabilityGrants: Record<MembershipCapability, readonly string[]> = {
  read: ["memberships.read"],
  create: ["memberships.create", "memberships.read", "periods.generate", "periods.read", "members.read", "plans.read"],
  update: ["memberships.update", "memberships.read"],
};

/**
 * What the refused request itself asked for, when that changes the reason.
 *
 * A Membership read that names a member is refused for a different reason
 * than a plain read: the API resolves the filtered Member through the Member
 * policies, so the `members.read` co-grant decides it. The web never guesses
 * this fact — the request states whether it names a member.
 */
export interface MembershipRequest {
  /** The read names a member, so the member read decides the refusal. */
  memberFiltered?: boolean;
}

/**
 * The denial a caller with this effective context must be told.
 *
 * The API stays the authority: this only decides which words describe a
 * refusal the API already made. A caller that demonstrably holds the grants
 * the route requires is never told "you do not have access to this
 * organization or site" — that wording is untrue for a role that may act on
 * the organization. Such a caller is told what the API actually refused.
 */
export function membershipForbiddenMessage(
  organization: MeContextOrganization,
  capability: MembershipCapability,
  request: MembershipRequest = {},
): string {
  // A legacy Owner/Manager keeps the historical wording: its denials are
  // organization and site scoped, and the API says nothing more specific.
  if (organization.role !== "custom") {
    return "Vous n’avez pas accès à cette salle ou à ce site.";
  }
  if (!customRoleHolds(organization, membershipCapabilityGrants[capability])) {
    // The role itself lacks the grant this operation needs. It may still act on
    // the organization in other ways, so it is not told it has no access to it.
    if (capability === "create") return "Votre rôle ne permet pas de créer des abonnements dans cette salle.";
    if (capability === "update") return "Votre rôle ne permet pas de modifier les abonnements de cette salle.";
    return "Votre rôle ne permet pas de voir les abonnements de cette salle.";
  }
  if (capability === "update") {
    return "Votre rôle peut modifier seulement le statut enregistré. La formule et les dates d’un abonnement existant ne changent pas, car votre rôle ne peut pas voir les règlements liés.";
  }
  if (capability === "create") {
    return "Votre rôle ne permet pas de créer un abonnement sur ce site.";
  }
  // A read that names a member is refused for the member read, not for the
  // membership read: the API resolves the filtered Member through the Member
  // policies, so the member-read co-grant decides it. The rule that hides the
  // filter on the list page is the same one, so the two never disagree.
  if (request.memberFiltered && !canFilterMembershipsByMember(organization)) {
    return MEMBERSHIP_MEMBER_FILTER_UNAVAILABLE;
  }
  return "Votre rôle ne permet pas de voir tous les abonnements demandés.";
}

export function membershipFailureMessage(
  failure: CustomerFailure,
  context?: {
    organization: MeContextOrganization;
    capability: MembershipCapability;
    /** What the refused request asked for, when that changes the reason. */
    request?: MembershipRequest;
  },
): string {
  if (failure === "forbidden" && context) {
    return membershipForbiddenMessage(context.organization, context.capability, context.request);
  }
  switch (failure) {
    case "unauthenticated": return "Votre session est terminée. Reconnectez-vous.";
    case "forbidden": return "Vous n’avez pas accès à cette salle ou à ce site.";
    case "validation": return "Vérifiez les informations de l’abonnement, puis réessayez.";
    case "not-found": return "Cet abonnement ou une fiche liée n’est pas disponible dans la salle sélectionnée.";
    case "organization-inactive": return "Cette salle est en lecture seule tant qu’elle n’est pas active.";
    case "conflict": return "Cette modification est en conflit avec le membre, la formule ou l’abonnement actuel.";
    case "uncertain-mutation": return "Nous n’avons pas pu confirmer l’enregistrement de l’abonnement. Rechargez-le avant de réessayer.";
    case "contract-error": return "Le service a renvoyé une réponse inattendue pour cet abonnement.";
    case "unavailable": return "Les abonnements sont temporairement indisponibles. Réessayez dans un instant.";
  }
}

/**
 * The wording for a refused Membership write.
 *
 * The API decides a write refusal in one order: the role's grants, then the
 * organization state, then the site scope. This names the first of the three
 * that applies, so the refusal names the cause the server would have
 * answered.
 *
 * - A role that lacks a grant of the route is told which capability it lacks.
 *   The server checks the grants before the organization state, so the
 *   organization state is not the reason it was refused.
 * - A role that holds the route's grants is told that the organization is
 *   read-only when the organization is not active. The server answers the
 *   same condition with ORGANIZATION_NOT_ACTIVE, whose own message names the
 *   same condition in the API's wording: the two agree on the condition, not
 *   on the string.
 * - A role that holds the grants in an active organization is refused for the
 *   site scope, and is told so.
 *
 * The server checks the site scope after the organization state, so a refusal
 * in a non-active organization never names the site.
 */
export function membershipWriteRefusalMessage(
  organization: MeContextOrganization,
  capability: MembershipWriteCapability,
): string {
  if (!roleHoldsMembershipGrants(organization, capability)) {
    // The role itself lacks a grant this operation needs.
    return membershipForbiddenMessage(organization, capability);
  }
  if (organization.status !== "active") {
    // The organization is read-only for every write, for every role.
    return membershipFailureMessage("organization-inactive");
  }
  if (capability === "update") {
    // The historical wording for an update refused at a site, for every role.
    return "Vous ne pouvez pas modifier les abonnements de ce site.";
  }
  // A creation refused at a site keeps the wording the create path has always
  // used for the caller's role.
  return membershipForbiddenMessage(organization, "create");
}

/**
 * The wording for a write the API refused, when the caller cannot know why.
 *
 * The API is the authority. The requester holds ONE verified context snapshot
 * for the page load, so the read that precedes a write and the write itself
 * see the SAME context: a permission revoked on the server after that
 * snapshot is not visible to the web, and the write is still dispatched and
 * refused by the server.
 *
 * When the snapshot explains the refusal - the role does not hold the grant,
 * the organization is read-only, the site is not assigned - that reason is
 * named. When it does not, the web cannot know why the API refused, so it says
 * that the access changed instead of naming a reason it cannot prove. It never
 * claims the role can do something the server just refused, and it is neither
 * a permission denial nor an outage.
 */
export function membershipUpdateForbiddenMessage(
  organization: MeContextOrganization | undefined,
  siteId: string,
): string {
  if (organization === undefined) return membershipAccessChangedMessage();
  if (canUpdateMembershipAtSite(organization, siteId)) return membershipAccessChangedMessage();
  return membershipWriteRefusalMessage(organization, "update");
}

/**
 * The wording for a Membership refusal the caller cannot attribute.
 *
 * Distinct from a permission denial (which says what the role may not do) and
 * from an outage (which says the service is temporarily unavailable): the
 * access changed, so the page has to be reloaded before the write can be
 * tried again.
 */
export function membershipAccessChangedMessage(): string {
  return "Votre accès aux abonnements a changé depuis le chargement de cette page. Rechargez la page et réessayez.";
}

/**
 * How a dependent relation read ends for the membership detail page.
 *
 * - "denied": the caller may not read the relation (403). The row may well
 *   exist; this role may not see it.
 * - "missing": the relation is not there, or not in the caller's scope (404).
 * - "failed": anything else — an outage, a malformed answer, a validation
 *   error. The page fails on it: an outage must never be presented as an
 *   unreadable relation.
 */
export type MembershipRelationOutcome = "denied" | "missing" | "failed";

export function membershipRelationOutcome(failure: CustomerFailure): MembershipRelationOutcome {
  if (failure === "forbidden") return "denied";
  if (failure === "not-found") return "missing";
  return "failed";
}

/**
 * The label the detail page shows for a relation it could not read.
 *
 * A denial and a missing relation are told apart: a denial names the role's
 * limit, a missing relation stays "unavailable". A failed read has no label —
 * the page fails instead of showing one.
 */
export function membershipRelationLabel(
  failure: CustomerFailure,
  relation: "member" | "plan" | "duration",
): string {
  const outcome = membershipRelationOutcome(failure);
  if (outcome === "failed") throw new Error("A failed relation read is not an unreadable relation");
  if (outcome === "denied") {
    if (relation === "member") return "Membre non visible pour votre rôle";
    if (relation === "plan") return "Formule non visible pour votre rôle";
    return "Non visible pour votre rôle";
  }
  if (relation === "member") return "Membre indisponible";
  if (relation === "plan") return "Formule indisponible";
  return "Indisponible";
}
