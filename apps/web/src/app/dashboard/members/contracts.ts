import { validUtcTimestamp } from "../../../lib/api/timestamp.ts";
import { parseMemberCode } from "../../../lib/member-code.ts";
import type { CustomerFailure, ResponseValidator } from "@/lib/api/customer-api";
import type { MeContextOrganization } from "@/lib/api/me-context";
import { parseInsuranceSummary, type InsuranceSummary } from "./insurance-contracts.ts";
import { memberMembershipSummaryField, type MembershipSummary } from "../_lib/membership-payment.ts";

export const MEMBER_FULL_NAME_MAX_LENGTH = 200;

export function memberFullName(member: {
  fullName?: string | null;
  firstName?: string | null;
  lastName?: string | null;
}): string {
  const full = member.fullName?.trim();
  if (full) return full;
  return [member.firstName?.trim(), member.lastName?.trim()].filter(Boolean).join(" ");
}

export interface Member {
  id: string;
  organizationId: string;
  siteId: string;
  memberCode: string | null;
  memberNumber: string | null;
  fullName: string;
  firstName: string;
  lastName: string;
  phone: string | null;
  email: string | null;
  status: "active" | "inactive";
  photoVersion: string | null;
  archivedAt: string | null;
  createdAt: string;
  updatedAt: string;
  membershipSummary?: MembershipSummary | null;
  insuranceSummary?: InsuranceSummary;
}

export interface MemberPage {
  items: Member[];
  limit: number;
  offset: number;
  hasMore: boolean;
  autoArchive?: true;
  insuranceEnabled?: true;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const MEMBER_NUMBER = /^GT-\d{6,}$/;
const text = (value: unknown): value is string => typeof value === "string";
const nullableText = (value: unknown): value is string | null => value === null || text(value);

function parseMember(value: unknown, requireMembershipSummary: boolean): Member {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("Invalid member");
  const record = value as Record<string, unknown>;
  const memberNumber = record.memberNumber ?? null;
  const photoVersion = record.photoVersion ?? null;
  const archivedAt = record.archivedAt ?? null;
  if (!text(record.id) || !UUID.test(record.id) || !text(record.organizationId) || !UUID.test(record.organizationId) ||
      !text(record.siteId) || !UUID.test(record.siteId) ||
      (memberNumber !== null && (!text(memberNumber) || !MEMBER_NUMBER.test(memberNumber))) ||
      (photoVersion !== null && (!text(photoVersion) || !UUID.test(photoVersion))) || !text(record.firstName) || !text(record.lastName) ||
      !nullableText(record.phone) || !nullableText(record.email) ||
      (record.status !== "active" && record.status !== "inactive") ||
      (archivedAt !== null && !validUtcTimestamp(archivedAt)) ||
      !validUtcTimestamp(record.createdAt) || !validUtcTimestamp(record.updatedAt)) {
    throw new Error("Invalid member");
  }
  const membershipSummary = memberMembershipSummaryField(record, requireMembershipSummary);
  return {
    id: record.id,
    organizationId: record.organizationId,
    siteId: record.siteId,
    memberCode: parseMemberCode(record.memberCode),
    memberNumber,
    fullName: text(record.fullName) && record.fullName.trim() ? record.fullName : memberFullName({ firstName: record.firstName, lastName: record.lastName }),
    firstName: record.firstName,
    lastName: record.lastName,
    phone: record.phone,
    email: record.email,
    status: record.status,
    photoVersion,
    archivedAt,
    createdAt: record.createdAt,
    updatedAt: record.updatedAt,
    ...(membershipSummary !== undefined ? { membershipSummary } : {}),
    ...(record.insuranceSummary === undefined ? {} : { insuranceSummary: parseInsuranceSummary(record.insuranceSummary) }),
  } as Member;
}

export const validateMember: ResponseValidator<Member> = (value) => parseMember(value, false);

function parseMemberPage(value: unknown, requireMembershipSummary: boolean): MemberPage {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("Invalid member page");
  const record = value as Record<string, unknown>;
  if (!Array.isArray(record.items) || typeof record.limit !== "number" || !Number.isInteger(record.limit) ||
      typeof record.offset !== "number" || !Number.isInteger(record.offset) || typeof record.hasMore !== "boolean" ||
      (record.autoArchive !== undefined && record.autoArchive !== true) ||
      (record.insuranceEnabled !== undefined && record.insuranceEnabled !== true)) {
    throw new Error("Invalid member page");
  }
  return {
    items: record.items.map((item) => parseMember(item, requireMembershipSummary)),
    limit: record.limit,
    offset: record.offset,
    hasMore: record.hasMore,
    ...(record.autoArchive === true ? { autoArchive: true as const } : {}),
    ...(record.insuranceEnabled === true ? { insuranceEnabled: true as const } : {}),
  };
}

export const validateMemberPage: ResponseValidator<MemberPage> = (value) => parseMemberPage(value, false);

export function memberResponseValidator(
  organizationId: string,
  expectedMemberId?: string,
  options: { requireMembershipSummary?: boolean } = {},
): ResponseValidator<Member> {
  const expectedOrganizationId = organizationId.toLowerCase();
  return (value) => {
    const member = parseMember(value, options.requireMembershipSummary === true);
    if (member.organizationId.toLowerCase() !== expectedOrganizationId ||
        (expectedMemberId && member.id.toLowerCase() !== expectedMemberId.toLowerCase())) {
      throw new Error("Wrong member identity or organization");
    }
    return member;
  };
}

export function memberPageResponseValidator(
  organizationId: string,
  limit: number,
  offset: number,
  requireMembershipSummary = false,
): ResponseValidator<MemberPage> {
  const expectedOrganizationId = organizationId.toLowerCase();
  return (value) => {
    const page = parseMemberPage(value, requireMembershipSummary);
    if (page.limit !== limit || page.offset !== offset || page.items.length > limit ||
        page.items.some((member) => member.organizationId.toLowerCase() !== expectedOrganizationId)) {
      throw new Error("Invalid member page scope or bounds");
    }
    return page;
  };
}

export function validUuid(value: string | undefined): value is string {
  return value !== undefined && UUID.test(value);
}

export const INVALID_MEMBER_PHONE_MESSAGE = "Saisissez un numéro marocain, comme 06 12 34 56 78 ou +212 6 12 34 56 78, ou un numéro étranger commençant par + et l’indicatif du pays. Vous pouvez aussi laisser le champ Téléphone vide.";

export const MEMBER_CREATE_UNCERTAIN_MESSAGE =
  "Nous n’avons pas pu confirmer la création du membre. Choisissez « Réessayer » : si le membre est déjà créé, vous retrouverez sa fiche, sans deuxième création. Vous pouvez aussi vérifier la liste des membres.";

export const MEMBER_GONE_MESSAGE = "Ce membre n’est plus accessible depuis vos sites.";
export const MEMBER_GONE_UNSAVED_MESSAGE = `${MEMBER_GONE_MESSAGE} Rien n’a été enregistré.`;

export function memberFailureMessage(failure: CustomerFailure, code?: string): string {
  switch (failure) {
    case "unauthenticated": return "Votre session est terminée. Reconnectez-vous.";
    case "forbidden": return "Vous n’avez pas accès à cette salle ou à ce site.";
    case "validation":
      if (code === "INVALID_MEMBER_PHONE") return INVALID_MEMBER_PHONE_MESSAGE;
      if (code === "INVALID_MEMBER_EMAIL") return "Saisissez une adresse e-mail valide, par exemple nom@exemple.com, ou laissez le champ E-mail vide.";
      return "Vérifiez les informations du membre, puis réessayez.";
    case "not-found": return "Ce membre n’est pas disponible dans la salle sélectionnée.";
    case "organization-inactive": return "Cette salle est en lecture seule tant qu’elle n’est pas active.";
    case "conflict": return "Cette modification est en conflit avec la fiche actuelle du membre.";
    case "uncertain-mutation": return "Nous n’avons pas pu confirmer l’enregistrement de la modification. Rechargez la fiche du membre avant de réessayer.";
    case "contract-error": return "Le service a renvoyé une réponse inattendue pour ce membre.";
    default: return "Les membres sont temporairement indisponibles. Réessayez dans un instant.";
  }
}

const memberListFilterKeys = ["q", "siteId", "status", "coverage", "insurance", "offset"] as const;
export type MemberListFilters = Partial<Record<(typeof memberListFilterKeys)[number], string | string[]>>;

function memberNavigationQuery(organizationId: string, filters: MemberListFilters) {
  const query = new URLSearchParams({ organization: organizationId });
  for (const key of memberListFilterKeys) {
    const value = filters[key];
    if (Array.isArray(value)) {
      for (const entry of value) query.append(key, entry);
    } else if (value !== undefined) {
      query.set(key, value);
    }
  }
  return query;
}

export function memberListHref(organizationId: string, filters: MemberListFilters = {}): string {
  return `/dashboard/members?${memberNavigationQuery(organizationId, filters)}`;
}

export function memberSiteName(organization: MeContextOrganization, siteId: string): string {
  return organization.sites.find((site) => site.id.toLowerCase() === siteId.toLowerCase())?.name ?? "Ancien site autorisé";
}

export function memberDetailHref(
  memberId: string, organizationId: string, filters: MemberListFilters = {}, membershipOffset?: number, periodOffset?: number,
): string {
  const query = memberNavigationQuery(organizationId, filters);
  if (membershipOffset !== undefined) query.set("membershipOffset", String(membershipOffset));
  if (periodOffset !== undefined) query.set("periodOffset", String(periodOffset));
  return `/dashboard/members/${encodeURIComponent(memberId)}?${query}`;
}

export function memberEditHref(memberId: string, organizationId: string): string {
  return `/dashboard/members/${encodeURIComponent(memberId)}/edit?organization=${encodeURIComponent(organizationId)}`;
}

/**
 * Granted catalogue keys for a custom-role organization, from the live
 * `customRole` block of `GET /v1/me/context`. Empty for legacy roles: Owner
 * and Manager access is enforced by the API from the live membership, not from
 * a permission list, so this helper only answers the custom-role question.
 *
 * A render hint only — every operation still resolves access on the server.
 */
export function customGrantedPermissions(
  organization: MeContextOrganization,
): readonly string[] {
  if (organization.role !== "custom") return [];
  return organization.customRole?.permissions ?? [];
}

/**
 * Effective Member write capability for a custom role: the action grant plus
 * the read co-grant the API requires. Exported for the creation page's
 * denied-reason selection; the create/edit gates above are the control rules.
 */
export function customRoleAllows(
  organization: MeContextOrganization,
  permission: "members.create" | "members.update" | "members.move" | "members.archive",
): boolean {
  // Mirror of the API co-grant rule: a write needs its action grant plus the
  // read co-grant the contracted echo requires. Runtime context permissions
  // are already filtered to rollout-activated actions, so only stored grants
  // are visible here — and a write-only stored grant still offers nothing.
  const granted = customGrantedPermissions(organization);
  return granted.includes(permission) && granted.includes("members.read");
}

function siteAssigned(organization: MeContextOrganization, siteId: string): boolean {
  return organization.sites.some(
    (site) => site.id.toLowerCase() === siteId.toLowerCase(),
  );
}

/**
 * Whether the selected organization's context permits Member creation.
 *
 * Legacy Owner/Manager staff keep their existing presentation rule (active
 * organization with at least one authorized site); a custom role additionally
 * needs the effective members.create grant plus the members.read co-grant the
 * API requires, so a write-only role is offered no control and no form.
 * Presentation only: the API enforces the live grants again on dispatch.
 */
export function canCreateMember(organization: MeContextOrganization): boolean {
  if (organization.status !== "active" || organization.sites.length === 0) {
    return false;
  }
  return (
    organization.role !== "custom" || customRoleAllows(organization, "members.create")
  );
}

/**
 * Whether the selected organization's context permits Member creation at one
 * site. Same rule as `canCreateMember`, bound to the requested site.
 */
export function canCreateMemberAtSite(
  organization: MeContextOrganization,
  siteId: string,
): boolean {
  return canCreateMember(organization) && siteAssigned(organization, siteId);
}

/**
 * Whether the selected organization's context permits editing the member at a
 * site.
 *
 * Legacy Owner/Manager staff keep their existing presentation rule; a custom
 * role additionally needs the effective members.update grant plus the
 * members.read co-grant, so a write-only role is offered no control and no
 * form. Presentation only — the API enforces the live grants on every
 * request.
 */
export function canEditMemberSite(
  organization: MeContextOrganization,
  siteId: string,
): boolean {
  if (organization.status !== "active" || !siteAssigned(organization, siteId)) {
    return false;
  }
  return (
    organization.role !== "custom" || customRoleAllows(organization, "members.update")
  );
}

export function canMoveMember(organization: MeContextOrganization, siteId: string): boolean {
  if (organization.status !== "active" || organization.sites.length < 2) return false;
  if (organization.role === "owner") return true;
  return organization.role === "custom" && siteAssigned(organization, siteId) && customRoleAllows(organization, "members.move");
}

export function canArchiveMember(organization: MeContextOrganization, siteId: string): boolean {
  if (organization.status !== "active") return false;
  if (organization.role === "owner") return true;
  return organization.role === "custom" && siteAssigned(organization, siteId) && customRoleAllows(organization, "members.archive");
}

/**
 * Whether the current context exposes any site choice for a list filter.
 *
 * Context sites are operational choices for active staff and read context for
 * a suspended Owner. An active staff member with no assignment and a suspended
 * non-Owner have no choices to offer; the domain APIs still decide which
 * historical records are readable, so hiding the control narrows no access.
 */
export function canFilterBySite(organization: MeContextOrganization): boolean {
  return organization.sites.length > 0;
}

export function canAssignCoverageBatch(organization: MeContextOrganization): boolean {
  return organization.status === "active" && organization.role === "owner";
}

export function canReadMembershipSummary(organization: MeContextOrganization): boolean {
  if (organization.role !== "custom") return true;
  const granted = customGrantedPermissions(organization);
  return granted.includes("memberships.read") && granted.includes("periods.read");
}
