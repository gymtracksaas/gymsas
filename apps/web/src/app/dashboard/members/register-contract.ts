import type { CustomerFailure, ResponseValidator } from "@/lib/api/customer-api";

import { INVALID_MEMBER_PHONE_MESSAGE, validateMember, type Member } from "./contracts.ts";
import { confirmedDuplicates } from "./possible-duplicates.ts";
import { validateMembership, type Membership } from "../memberships/contracts.ts";
import { cashCodeCopy } from "../deadlines/cash-code-copy.ts";
import { cashRecovery } from "../deadlines/checkout-recovery.ts";
import { parseReceiptSummary, type ReceiptSummary } from "../deadlines/receipt.ts";

export const REGISTER_COLLECT_LABEL = "Nouveau membre et encaissement";

export interface RegisterCollectResult {
  member: Member;
  membership: Membership;
  periodId: string;
  receipt: ReceiptSummary;
}

export type RegistrationReceiptLookup = { status: "found"; receipt: ReceiptSummary } | { status: "unconfirmed" };

export function registrationReceiptLookup(value: unknown): RegistrationReceiptLookup {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("Invalid registration receipt lookup");
  const row = value as Record<string, unknown>;
  if (row.status === "unconfirmed" && !Object.hasOwn(row, "receipt")) return { status: row.status };
  if (row.status === "found") {
    const receipt = parseReceiptSummary(row.receipt);
    if (receipt.exempt || receipt.paymentId) return { status: row.status, receipt };
  }
  throw new Error("Invalid registration receipt lookup");
}

export const REGISTRATION_INACCESSIBLE_MESSAGE =
  "Une demande d’inscription existe déjà, mais ce membre n’est plus accessible depuis vos sites. N’encaissez pas de nouveau. Demandez au propriétaire de la salle de vérifier.";

export interface RegisterCollectFields {
  organizationId: string;
  siteId: string;
  firstName: string;
  lastName: string;
  phone: string | null;
  email: string | null;
  planId: string;
  startDate: string | null;
  pin: string | null;
  idempotencyKey: string;
  confirmedDuplicateIds: string[];
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const DATE = /^\d{4}-\d{2}-\d{2}$/;
const PIN = /^[0-9]{4}$/;

export function registerCollectValidator(organizationId: string): ResponseValidator<RegisterCollectResult> {
  const expectedOrganizationId = organizationId.toLowerCase();
  return (value) => {
    if (typeof value !== "object" || value === null || Array.isArray(value)) throw new Error("Invalid registration");
    const row = value as Record<string, unknown>;
    const member = validateMember(row.member);
    const membership = validateMembership(row.membership);
    if (typeof row.periodId !== "string" || !UUID.test(row.periodId) ||
        member.organizationId.toLowerCase() !== expectedOrganizationId ||
        membership.organizationId.toLowerCase() !== expectedOrganizationId) {
      throw new Error("Invalid registration scope");
    }
    return {
      member,
      membership,
      periodId: row.periodId,
      receipt: parseReceiptSummary(row.receipt),
    };
  };
}

export function registerCollectFields(data: FormData): RegisterCollectFields | null {
  const value = (key: string): string => {
    const entry = data.get(key);
    return typeof entry === "string" ? entry.trim() : "";
  };
  const organizationId = value("organizationId");
  const siteId = value("siteId");
  const idempotencyKey = value("idempotencyKey");
  const firstName = value("firstName");
  const lastName = value("lastName");
  const planId = value("planId");
  if (!UUID.test(organizationId) || !UUID.test(siteId) || !UUID.test(idempotencyKey) || !UUID.test(planId) ||
      !firstName || firstName.length > 100 || !lastName || lastName.length > 100) {
    return null;
  }
  const phone = value("phone");
  const email = value("email");
  const startDate = value("startDate");
  const pin = value("pin");
  if (startDate && !DATE.test(startDate)) return null;
  if (pin && !PIN.test(pin)) return null;
  const confirmedDuplicateIds = confirmedDuplicates(data);
  if (!confirmedDuplicateIds) return null;
  return {
    organizationId,
    siteId,
    firstName,
    lastName,
    phone: phone || null,
    email: email || null,
    planId,
    startDate: startDate || null,
    pin: pin || null,
    idempotencyKey,
    confirmedDuplicateIds,
  };
}

export function registerCollectBody(fields: RegisterCollectFields): Record<string, unknown> {
  return {
    siteId: fields.siteId,
    firstName: fields.firstName,
    lastName: fields.lastName,
    planId: fields.planId,
    ...(fields.phone ? { phone: fields.phone } : {}),
    ...(fields.email ? { email: fields.email } : {}),
    ...(fields.startDate ? { startDate: fields.startDate } : {}),
    ...(fields.pin ? { pin: fields.pin } : {}),
    confirmedDuplicateIds: fields.confirmedDuplicateIds,
  };
}

export function replayableRegistration(data: FormData): FormData {
  const replay = new FormData();
  for (const [key, value] of data.entries()) {
    if (typeof value === "string") replay.set(key, value);
  }
  return replay;
}

export function authorizedChoice(selected: string, options: ReadonlyArray<{ id: string }>): string {
  return options.some((option) => option.id === selected) ? selected : "";
}

export function retryBlocked(flight: { pending: boolean; retryPending: boolean; attemptCaptured: boolean }): boolean {
  return flight.pending || flight.retryPending || !flight.attemptCaptured;
}

export function cashCodeSetupResolved(input: { recovery?: ReturnType<typeof cashRecovery>; codeSavedVersion: number; requiredVersion: number | null }): boolean {
  return input.recovery === "required" && input.requiredVersion !== null && input.codeSavedVersion > input.requiredVersion;
}

export function registerPinRequired(input: { cashPinRequired: boolean; recoveryCode?: string; recovery?: ReturnType<typeof cashRecovery>; planPrice: string | null }): boolean {
  if (input.recovery === "permission") return false;
  if (input.planPrice === null || input.planPrice === "0.00") return false;
  return input.cashPinRequired || input.recoveryCode === "CASH_CODE_REQUIRED";
}

export function registerCollectFailureMessage(failure: CustomerFailure, code?: string, denial: "access" | "cash" = "access"): string {
  const recovery = cashRecovery({ failure, code });
  if (recovery === "required") return `${cashCodeCopy.recovery.required} Choisissez « ${cashCodeCopy.title} », puis réessayez le même encaissement.`;
  if (recovery === "permission") {
    return denial === "cash" ? cashCodeCopy.recovery.permission : "Vous n’avez pas accès à cette salle ou à ce site.";
  }
  if (recovery) return cashCodeCopy.recovery[recovery];
  switch (code) {
    case "INVALID_MEMBER_PHONE": return INVALID_MEMBER_PHONE_MESSAGE;
    case "INVALID_MEMBER_EMAIL": return "Saisissez une adresse e-mail valide, par exemple nom@exemple.com, ou laissez le champ E-mail vide.";
  }
  switch (failure) {
    case "unauthenticated": return "Votre session est terminée. Reconnectez-vous.";
    case "forbidden": return "Vous n’avez pas accès à cette salle ou à ce site.";
    case "validation": return "Vérifiez les informations du membre, puis réessayez.";
    case "not-found": return "Cette formule ou ce site n’est pas disponible dans la salle sélectionnée.";
    case "organization-inactive": return "Cette salle est en lecture seule tant qu’elle n’est pas active.";
    case "conflict": return "Cette inscription est en conflit avec les fiches actuelles du membre ou de la formule.";
    case "contract-error": return "Le service a renvoyé une réponse inattendue pour cette inscription.";
    default: return "L’inscription est temporairement indisponible. Réessayez la même opération pour vérifier son résultat.";
  }
}
