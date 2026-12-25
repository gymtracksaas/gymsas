"use server";

import { revalidatePath } from "next/cache";

import { createCustomerApiRequester } from "@/lib/api/customer-api";
import {
  STAFF_CREATION_UNKNOWN_MESSAGE,
  validateCreateStaffOutcome,
  validateStaffAssignmentPreview,
  updateStaffAssignmentResponseValidator,
  type CreateStaffOutcome,
  type StaffAssignmentPreview,
  type UpdateStaffAssignmentOutcome,
  deactivateStaffResponseValidator,
  staffFailureMessage,
  type DeactivateStaffOutcome,
} from "./contracts";

export interface CreateStaffState {
  message: string | null;
  outcomeUnknown?: boolean;
  displayName?: string;
  email?: string;
  customRoleId?: string;
  siteIds?: string[];
  idempotencyKey?: string;
  field?: "displayName" | "email" | "customRoleId";
  created?: CreatedStaffResult;
}

export interface CreatedStaffResult {
  displayName: string;
  email: string;
  customRoleId: string;
  siteIds: string[];
}
export type CreateStaffAction = (state: CreateStaffState, data: FormData) => Promise<CreateStaffState>;

const field = (data: FormData, name: string): string => {
  const entry = data.get(name);
  return typeof entry === "string" ? entry.trim() : "";
};

export async function createStaffAction(_state: CreateStaffState, data: FormData): Promise<CreateStaffState> {
  const organizationId = field(data, "organizationId");
  const displayName = field(data, "displayName");
  const email = field(data, "email").toLowerCase();
  const customRoleId = field(data, "customRoleId");
  const idempotencyKey = field(data, "idempotencyKey");
  const siteIds = data.getAll("siteIds").filter((entry): entry is string => typeof entry === "string");
  const preserved = { displayName, email, customRoleId, siteIds, idempotencyKey };
  if (!displayName) return { ...preserved, field: "displayName", message: "Saisissez le nom de la personne." };
  const atIndex = email.indexOf("@");
  const domainDotIndex = email.indexOf(".", atIndex + 2);
  if (
    email.length > 254 ||
    atIndex <= 0 ||
    atIndex !== email.lastIndexOf("@") ||
    domainDotIndex === -1 ||
    domainDotIndex === email.length - 1 ||
    /\s/.test(email)
  ) {
    return { ...preserved, field: "email", message: "Saisissez une adresse e-mail complète, par exemple nom@exemple.com." };
  }
  if (!customRoleId) return { ...preserved, field: "customRoleId", message: "Choisissez un rôle." };
  if (!organizationId || !/^[A-Za-z0-9._:-]{16,200}$/.test(idempotencyKey)) {
    return { ...preserved, message: staffFailureMessage("validation") };
  }

  const result = await createCustomerApiRequester().mutate<CreateStaffOutcome>({
    path: "/staff",
    organizationId,
    method: "POST",
    idempotencyKey,
    body: { displayName, email, ...(customRoleId === "cashier" ? { rolePreset: "cashier" } : { customRoleId }), siteIds },
    validateResponse: validateCreateStaffOutcome,
  });
  if (!result.ok) {
    if (result.failure === "uncertain-mutation") {
      return { ...preserved, outcomeUnknown: true, message: STAFF_CREATION_UNKNOWN_MESSAGE };
    }
    if (customRoleId === "cashier" && result.failure === "conflict") {
      return { ...preserved, message: "Création impossible en l’état. Vérifiez si le compte existe déjà, si un rôle Caissier a d’autres droits ou si une autorisation est désactivée." };
    }
    return { ...preserved, message: staffFailureMessage(result.failure) };
  }
  revalidatePath("/dashboard/staff");
  if (result.data.status === "reconciliation_required") {
    return { ...preserved, outcomeUnknown: true, message: "Le résultat de la demande doit être vérifié. Réessayez avec les mêmes informations : aucun compte ne sera créé en double." };
  }
  return { message: null, created: { displayName, email, customRoleId, siteIds } };
}

export interface DeactivateStaffState {
  message: string | null;
  outcome?: "success" | "error";
}

export type DeactivateStaffAction = (
  state: DeactivateStaffState,
  data: FormData,
) => Promise<DeactivateStaffState>;

const CONFIRM_VALUE = "confirmed";
const value = (data: FormData, key: string): string => {
  const entry = data.get(key);
  return typeof entry === "string" ? entry.trim() : "";
};

/**
 * Owner confirms deactivation, then the trusted API revokes access.
 *
 * The confirmation is enforced twice: the client form only submits the marker
 * after an explicit confirm step, and this action refuses a submission without
 * it. Authorization stays server-side — the API re-resolves the caller's live
 * Owner membership, so hiding the button is never the control.
 */
export async function deactivateStaffAction(
  _state: DeactivateStaffState,
  data: FormData,
): Promise<DeactivateStaffState> {
  const organizationId = value(data, "organizationId");
  const staffMembershipId = value(data, "staffMembershipId");
  if (!organizationId || !staffMembershipId) {
    return { message: "Choisissez la personne à désactiver.", outcome: "error" };
  }
  if (value(data, "confirm") !== CONFIRM_VALUE) {
    return { message: "Confirmez la désactivation avant de continuer.", outcome: "error" };
  }

  const result = await createCustomerApiRequester().mutate<DeactivateStaffOutcome>({
    path: `/staff/${staffMembershipId.toLowerCase()}/deactivate`,
    organizationId,
    method: "POST",
    validateResponse: deactivateStaffResponseValidator(organizationId, staffMembershipId),
  });
  if (!result.ok) return { message: staffFailureMessage(result.failure), outcome: "error" };

  revalidatePath("/dashboard");
  revalidatePath("/dashboard/staff");
  revalidatePath(`/dashboard/staff/${staffMembershipId.toLowerCase()}`);
  return {
    message: result.data.changed
      ? "L’accès à cette salle est révoqué. Le compte garde sa connexion et ses accès à d’autres salles."
      : "Cette personne était déjà désactivée.",
    outcome: "success",
  };
}

export interface AssignmentPreviewResult {
  ok: boolean;
  message: string;
  preview?: StaffAssignmentPreview;
}

/** Owner requests a read-only preview of one exact role/site replacement. */
export async function previewAssignmentAction(input: {
  organizationId: string;
  staffMembershipId: string;
  customRoleId: string;
  siteIds: string[];
}): Promise<AssignmentPreviewResult> {
  if (!input.organizationId || !input.staffMembershipId || !input.customRoleId) {
    return { ok: false, message: "Choisissez un rôle personnalisé et les sites avant de voir la modification." };
  }
  const result = await createCustomerApiRequester().mutate<StaffAssignmentPreview>({
    path: `/staff/${encodeURIComponent(input.staffMembershipId)}/assignment-edits`,
    organizationId: input.organizationId,
    method: "POST",
    body: { customRoleId: input.customRoleId, siteIds: input.siteIds },
    validateResponse: validateStaffAssignmentPreview,
  });
  if (!result.ok) {
    return { ok: false, message: staffFailureMessage(result.failure) };
  }
  return { ok: true, message: "Vérifiez la modification exacte, puis confirmez-la.", preview: result.data };
}

export interface AssignmentConfirmResult {
  ok: boolean;
  unknown: boolean;
  message: string;
}

/** Owner confirms exactly the reviewed preview; no automatic retry follows. */
export async function confirmAssignmentAction(input: {
  organizationId: string;
  staffMembershipId: string;
  intent: string;
}): Promise<AssignmentConfirmResult> {
  const result = await createCustomerApiRequester().mutate<UpdateStaffAssignmentOutcome>({
    path: `/staff/${encodeURIComponent(input.staffMembershipId)}/assignment-edits/confirm`,
    organizationId: input.organizationId,
    method: "POST",
    body: { intent: input.intent },
    validateResponse: updateStaffAssignmentResponseValidator(input.organizationId, input.staffMembershipId),
  });
  if (!result.ok) {
    if (result.failure === "uncertain-mutation") {
      return { ok: false, unknown: true, message: "Le résultat est inconnu. Rechargez la fiche de cette personne avant toute autre modification. Aucune nouvelle tentative n’a été envoyée." };
    }
    if (result.failure === "conflict") {
      return { ok: false, unknown: false, message: "La personne ou le rôle choisi a changé. Vérifiez de nouveau la modification avec les valeurs actuelles." };
    }
    return { ok: false, unknown: false, message: staffFailureMessage(result.failure) };
  }
  revalidatePath("/dashboard/staff");
  revalidatePath(`/dashboard/staff/${input.staffMembershipId}`);
  return {
    ok: true,
    unknown: false,
    message: result.data.changed
      ? "Rôle et sites mis à jour. Le nouvel accès s’applique immédiatement."
      : "Aucune modification nécessaire. L’accès actuel correspond déjà à votre choix.",
  };
}
