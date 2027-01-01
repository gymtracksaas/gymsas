import { validUtcTimestamp } from "../../../lib/api/timestamp.ts";
import type { CustomerFailure, ResponseValidator } from "@/lib/api/customer-api";
import type { MeContextOrganization } from "@/lib/api/me-context";

/**
 * Owner staff-administration contracts (GYM-85).
 *
 * `siteIds` are the active site assignments at read time. There is no staff
 * profile or email in this slice, so a staff account is identified by its staff
 * membership id and its Auth account id; the UI never invents a name for it.
 */
export interface StaffMember {
  id: string;
  organizationId: string;
  authUserId: string;
  displayName: string | null;
  contactEmail: string | null;
  customRoleId: string | null;
  customRoleName: string | null;
  /**
   * The legacy role, or `null` when the membership is governed by a custom role
   * (GYM-81). A custom role is never reported as `"manager"`; this directory
   * does not expose the custom role's label yet (that is GYM-84 work).
   */
  role: "owner" | "manager" | null;
  status: "active" | "deactivated";
  revokedAt: string | null;
  siteIds: string[];
  photoVersion?: string | null;
  hasOpenCash?: boolean;
  createdAt: string;
}

export interface StaffPage {
  items: StaffMember[];
  limit: number;
  offset: number;
  hasMore: boolean;
}

export interface DeactivateStaffOutcome {
  staff: StaffMember;
  /** false when the account was already deactivated. */
  changed: boolean;
}

export interface CreateStaffOutcome { operationId: string; status: "provisioned" | "reconciliation_required" }

export interface StaffAssignmentRole {
  id: string | null;
  name: string | null;
  effectivePermissions: string[];
}

export interface StaffAssignmentPreview {
  staffMembershipId: string;
  organizationId: string;
  sourceRevision: number;
  currentRole: StaffAssignmentRole;
  proposedRole: StaffAssignmentRole;
  currentSiteIds: string[];
  proposedSiteIds: string[];
  addedSiteIds: string[];
  removedSiteIds: string[];
  effectiveAdded: string[];
  effectiveRemoved: string[];
  intent: string;
  expiresAt: string;
}

export interface UpdateStaffAssignmentOutcome {
  staff: StaffMember;
  changed: boolean;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const text = (value: unknown): value is string => typeof value === "string";

export const validateStaffMember: ResponseValidator<StaffMember> = (value) => {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("Invalid staff member");
  const record = value as Record<string, unknown>;
  if (!text(record.id) || !UUID.test(record.id) ||
      !text(record.organizationId) || !UUID.test(record.organizationId) ||
      !text(record.authUserId) || !UUID.test(record.authUserId) ||
      !(record.displayName === null || text(record.displayName)) ||
      !(record.contactEmail === null || text(record.contactEmail)) ||
      !(record.customRoleId === null || (text(record.customRoleId) && UUID.test(record.customRoleId))) ||
      !(record.customRoleName === null || text(record.customRoleName)) ||
      typeof record.assignmentRevision !== "number" ||
      !Number.isInteger(record.assignmentRevision) ||
      record.assignmentRevision < 1 ||
      (record.role !== "owner" && record.role !== "manager" && record.role !== null) ||
      (record.status !== "active" && record.status !== "deactivated") ||
      !Array.isArray(record.siteIds) || !record.siteIds.every((site) => text(site) && UUID.test(site)) ||
      (record.hasOpenCash!==undefined&&typeof record.hasOpenCash!=="boolean") ||
      !(record.photoVersion === undefined || record.photoVersion === null || (text(record.photoVersion) && UUID.test(record.photoVersion))) ||
      !validUtcTimestamp(record.createdAt) ||
      (record.status === "active" ? record.revokedAt !== null : !validUtcTimestamp(record.revokedAt))) {
    throw new Error("Invalid staff member");
  }
  return {
    id: record.id,
    organizationId: record.organizationId,
    authUserId: record.authUserId,
    displayName: record.displayName as string | null,
    contactEmail: record.contactEmail as string | null,
    customRoleId: record.customRoleId as string | null,
    customRoleName: record.customRoleName as string | null,
    assignmentRevision: record.assignmentRevision,
    role: record.role,
    status: record.status,
    revokedAt: record.revokedAt,
    siteIds: record.siteIds,
    ...(typeof record.hasOpenCash==="boolean"?{hasOpenCash:record.hasOpenCash}:{}),
    ...(record.photoVersion === undefined ? {} : { photoVersion: record.photoVersion }),
    createdAt: record.createdAt,
  } as StaffMember;
};

export const validateStaffPage: ResponseValidator<StaffPage> = (value) => {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("Invalid staff page");
  const record = value as Record<string, unknown>;
  if (!Array.isArray(record.items) || typeof record.limit !== "number" || !Number.isInteger(record.limit) ||
      typeof record.offset !== "number" || !Number.isInteger(record.offset) || typeof record.hasMore !== "boolean") {
    throw new Error("Invalid staff page");
  }
  return { items: record.items.map(validateStaffMember), limit: record.limit, offset: record.offset, hasMore: record.hasMore };
};

export function staffMemberResponseValidator(
  organizationId: string,
  expectedStaffMembershipId?: string,
): ResponseValidator<StaffMember> {
  const expectedOrganizationId = organizationId.toLowerCase();
  return (value) => {
    const staff = validateStaffMember(value);
    if (staff.organizationId.toLowerCase() !== expectedOrganizationId ||
        (expectedStaffMembershipId && staff.id.toLowerCase() !== expectedStaffMembershipId.toLowerCase())) {
      throw new Error("Wrong staff identity or organization");
    }
    return staff;
  };
}

export const validateCreateStaffOutcome: ResponseValidator<CreateStaffOutcome> = (value) => {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("Invalid staff creation outcome");
  const record = value as Record<string, unknown>;
  if (!text(record.operationId) || !UUID.test(record.operationId) ||
      (record.status !== "provisioned" && record.status !== "reconciliation_required")) throw new Error("Invalid staff creation outcome");
  return { operationId: record.operationId, status: record.status };
};

const isUuid = (value: unknown): value is string => text(value) && UUID.test(value);
const stringList = (value: unknown): value is string[] =>
  Array.isArray(value) && value.every((entry) => text(entry));
const uuidList = (value: unknown): value is string[] =>
  Array.isArray(value) && value.every((entry) => isUuid(entry));

const validateAssignmentRole = (value: unknown): StaffAssignmentRole => {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("Invalid role preview");
  const record = value as Record<string, unknown>;
  if (!(record.id === null || isUuid(record.id)) ||
      !(record.name === null || text(record.name)) ||
      !stringList(record.effectivePermissions)) throw new Error("Invalid role preview");
  return {
    id: record.id as string | null,
    name: record.name as string | null,
    effectivePermissions: record.effectivePermissions,
  };
};

export const validateStaffAssignmentPreview: ResponseValidator<StaffAssignmentPreview> = (value) => {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("Invalid assignment preview");
  const record = value as Record<string, unknown>;
  if (!isUuid(record.staffMembershipId) || !isUuid(record.organizationId) ||
      typeof record.sourceRevision !== "number" || !Number.isInteger(record.sourceRevision) || record.sourceRevision < 1 ||
      !uuidList(record.currentSiteIds) || !uuidList(record.proposedSiteIds) ||
      !uuidList(record.addedSiteIds) || !uuidList(record.removedSiteIds) ||
      !stringList(record.effectiveAdded) || !stringList(record.effectiveRemoved) ||
      !isUuid(record.intent) || !text(record.expiresAt)) throw new Error("Invalid assignment preview");
  return {
    staffMembershipId: record.staffMembershipId,
    organizationId: record.organizationId,
    sourceRevision: record.sourceRevision,
    currentRole: validateAssignmentRole(record.currentRole),
    proposedRole: validateAssignmentRole(record.proposedRole),
    currentSiteIds: record.currentSiteIds,
    proposedSiteIds: record.proposedSiteIds,
    addedSiteIds: record.addedSiteIds,
    removedSiteIds: record.removedSiteIds,
    effectiveAdded: record.effectiveAdded,
    effectiveRemoved: record.effectiveRemoved,
    intent: record.intent,
    expiresAt: record.expiresAt,
  };
};

export function updateStaffAssignmentResponseValidator(organizationId: string, staffMembershipId: string): ResponseValidator<UpdateStaffAssignmentOutcome> {
  return (value) => {
    if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("Invalid reassignment outcome");
    const record = value as Record<string, unknown>;
    if (typeof record.changed !== "boolean") throw new Error("Invalid reassignment outcome");
    const staff = staffMemberResponseValidator(organizationId, staffMembershipId)(record.staff);
    return { staff, changed: record.changed };
  };
}

export function staffPageResponseValidator(
  organizationId: string,
  limit: number,
  offset: number,
): ResponseValidator<StaffPage> {
  const expectedOrganizationId = organizationId.toLowerCase();
  return (value) => {
    const page = validateStaffPage(value);
    if (page.limit !== limit || page.offset !== offset || page.items.length > limit ||
        page.items.some((staff) => staff.organizationId.toLowerCase() !== expectedOrganizationId)) {
      throw new Error("Invalid staff page scope or bounds");
    }
    return page;
  };
}

export function deactivateStaffResponseValidator(
  organizationId: string,
  staffMembershipId: string,
): ResponseValidator<DeactivateStaffOutcome> {
  const expectedOrganizationId = organizationId.toLowerCase();
  return (value) => {
    if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("Invalid deactivation");
    const record = value as Record<string, unknown>;
    if (typeof record.changed !== "boolean") throw new Error("Invalid deactivation");
    const staff = validateStaffMember(record.staff);
    if (staff.organizationId.toLowerCase() !== expectedOrganizationId ||
        staff.id.toLowerCase() !== staffMembershipId.toLowerCase() ||
        staff.status !== "deactivated") {
      throw new Error("Invalid deactivation outcome");
    }
    return { staff, changed: record.changed };
  };
}

export function validUuid(value: string | undefined): value is string {
  return value !== undefined && UUID.test(value);
}

/**
 * The Owner-only Deactivate control. A protected Owner is never offered the
 * action, an already-deactivated account is terminal, and a non-active
 * organization is read-only. Custom-role staff (`role: null`) are ordinary
 * deactivatable staff, exactly as the API's NULL-safe predicate treats them.
 */
export function canDeactivateStaff(organization: MeContextOrganization, staff: StaffMember): boolean {
  return organization.status === "active" &&
    organization.role === "owner" &&
    staff.role !== "owner" &&
    staff.status === "active";
}

/** List-row account label: truthful for Owner, Manager and custom roles alike. */
export function staffAccountRoleLabel(staff: StaffMember): string {
  if (staff.role === "owner") return "Compte propriétaire";
  if (staff.role === "manager") return "Compte Manager";
  return "Compte avec un rôle personnalisé";
}

export function staffDisplayLabel(staff: StaffMember): string {
  return staff.displayName?.trim() || staff.contactEmail?.trim() || staffAccountRoleLabel(staff);
}

/** Detail-row role label; the protected Owner is called out as such. */
export function staffRoleDetailLabel(staff: StaffMember): string {
  if (staff.role === "owner") return "Propriétaire (protégé)";
  if (staff.role === "manager") return "Manager";
  return staff.customRoleName ? `Rôle personnalisé : ${staff.customRoleName}` : "Rôle personnalisé";
}

/** Truthful state copy: deactivated is terminal in Sprint 2 (no reactivation). */
export function staffStateLabel(staff: StaffMember): string {
  return staff.status === "deactivated" ? "Désactivé" : "Actif";
}

export function staffRowRoleLabel(staff: StaffMember): string {
  if (staff.role === "owner") return "Propriétaire";
  if (staff.role === "manager") return "Manager";
  return staff.customRoleName?.trim() || "Rôle personnalisé";
}

export function staffSiteAccessLabel(
  staff: StaffMember,
  sites: readonly { id: string; name: string }[],
  shown = Number.POSITIVE_INFINITY,
): string {
  if (staff.role === "owner" && staff.status === "active") return "Tous les sites · Propriétaire";
  const names = staff.siteIds
    .map((siteId) => sites.find((site) => site.id.toLowerCase() === siteId.toLowerCase())?.name)
    .filter((name): name is string => typeof name === "string");
  if (names.length === 0) return "Aucun accès à un site";
  const hidden = names.length - shown;
  return hidden > 0 ? `${names.slice(0, shown).join(", ")} +${hidden}` : names.join(", ");
}

export function staffRows(items: readonly StaffMember[]): { staff: StaffMember; name: string; email: string | null }[] {
  const label = (staff: StaffMember) => staff.displayName?.trim() || "Nom indisponible";
  const counts = new Map<string, number>();
  for (const staff of items) {
    const key = label(staff).toLowerCase();
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  return items.map((staff) => {
    const name = label(staff);
    const ambiguous = !staff.displayName?.trim() || (counts.get(name.toLowerCase()) ?? 0) > 1;
    return { staff, name, email: ambiguous ? staff.contactEmail?.trim() || "E-mail indisponible" : null };
  });
}

export const STAFF_CREATION_UNKNOWN_MESSAGE =
  "Le résultat est inconnu. Réessayez avec les mêmes informations : la demande sera vérifiée sans créer de doublon.";

export function staffFailureMessage(failure: CustomerFailure): string {
  switch (failure) {
    case "unauthenticated": return "Votre session est terminée. Reconnectez-vous.";
    case "forbidden": return "Seul un propriétaire peut gérer l’équipe.";
    case "validation": return "Vérifiez les informations de la personne et réessayez.";
    case "not-found": return "Cette personne n’est pas disponible dans la salle choisie.";
    case "organization-inactive": return "Cette salle est en lecture seule tant qu’elle n’est pas active : les accès de l’équipe ne peuvent pas changer.";
    case "conflict": return "Cette modification ne correspond plus à la fiche actuelle de la personne.";
    case "uncertain-mutation": return "Nous n’avons pas pu confirmer l’enregistrement de la modification. Rechargez la page avant de réessayer.";
    case "contract-error": return "Le service a renvoyé une réponse inattendue pour l’équipe.";
    case "unavailable": return "La gestion de l’équipe est temporairement indisponible. Réessayez dans un instant.";
  }
}

export function staffListHref(organizationId: string, query = ""): string {
  return `/dashboard/staff?organization=${encodeURIComponent(organizationId)}${query}`;
}

export function staffDetailHref(staffMembershipId: string, organizationId: string): string {
  return `/dashboard/staff/${encodeURIComponent(staffMembershipId)}?organization=${encodeURIComponent(organizationId)}`;
}
