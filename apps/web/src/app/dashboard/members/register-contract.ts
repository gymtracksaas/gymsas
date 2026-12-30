import { feeFields } from "../_lib/fee-confirmation.ts";
import type { CustomerFailure, ResponseValidator } from "@/lib/api/customer-api";

import { INVALID_MEMBER_PHONE_MESSAGE, validateMember, type Member } from "./contracts.ts";
import { confirmedDuplicates } from "./possible-duplicates.ts";
import { validateMembership, type Membership } from "../memberships/contracts.ts";
import { cashCodeCopy } from "../deadlines/cash-code-copy.ts";
import { cashRecovery } from "../deadlines/checkout-recovery.ts";
import { parseReceiptSummary, type ReceiptSummary } from "../deadlines/receipt.ts";
import { parseMembershipChanged, type MembershipChanged } from "../_lib/membership-creation.ts";
import { parsePaymentChoice, type PaymentChoice } from "../_lib/membership-payment.ts";
import { postedOffer } from "../_lib/offers.ts";
import { postedPriceChange, priceChangeRefusal, type PriceChange } from "../_lib/price-change.ts";
import { postedInsurance, type InsuranceFields } from "../_lib/insurance-confirmation.ts";
import { isQuoteVersion } from "../_lib/quote.ts";

export const REGISTER_COLLECT_LABEL = "Nouveau membre et encaissement";

export type RegisterCollectResult =
  | { kind: "saved"; member: Member; membership: Membership; periodId: string; receipt: ReceiptSummary | null }
  | { kind: "changed"; membershipChanged: MembershipChanged };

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

export interface RegisterCollectFields extends InsuranceFields {
  organizationId: string;
  siteId: string;
  fullName: string;
  phone: string | null;
  email: string | null;
  planId: string;
  startDate: string | null;
  endDate: string | null;
  price: string | null;
  payment: PaymentChoice | null;
  pin: string | null;
  idempotencyKey: string;
  confirmedDuplicateIds: string[];
  quoteVersion?: string;
  priceChange?: PriceChange;
  offerId?: string;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const DATE = /^\d{4}-\d{2}-\d{2}$/;
const PIN = /^[0-9]{4}$/;
const PRICE = /^(0|[1-9][0-9]{0,9})\.[0-9]{2}$/;

export function registerCollectValidator(organizationId: string, payment?: PaymentChoice | null): ResponseValidator<RegisterCollectResult> {
  const expectedOrganizationId = organizationId.toLowerCase();
  return (value) => {
    if (typeof value !== "object" || value === null || Array.isArray(value)) throw new Error("Invalid registration");
    const row = value as Record<string, unknown>;
    if (Object.hasOwn(row, "membershipChanged")) {
      if (!payment) throw new Error("Unexpected membership change");
      return { kind: "changed", membershipChanged: parseMembershipChanged(row.membershipChanged) };
    }
    const member = validateMember(row.member);
    const membership = validateMembership(row.membership);
    if (typeof row.periodId !== "string" || !UUID.test(row.periodId) ||
        member.organizationId.toLowerCase() !== expectedOrganizationId ||
        membership.organizationId.toLowerCase() !== expectedOrganizationId ||
        membership.memberId.toLowerCase() !== member.id.toLowerCase()) {
      throw new Error("Invalid registration scope");
    }
    const receipt = payment === "later" && row.receipt === null ? null : parseReceiptSummary(row.receipt);
    if (payment === "later" && receipt && (!(receipt.insurance || receipt.fees?.length) || receipt.insurance?.membershipPaid || receipt.membershipPaid === true)) throw new Error("Unexpected registration receipt");
    return { kind: "saved", member, membership, periodId: row.periodId, receipt };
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
  const fullName = value("fullName");
  const planId = value("planId");
  if (!UUID.test(organizationId) || !UUID.test(siteId) || !UUID.test(idempotencyKey) || !UUID.test(planId) ||
      !fullName || fullName.length > 200) {
    return null;
  }
  const phone = value("phone");
  const email = value("email");
  const startDate = value("startDate");
  const endDate = value("endDate");
  const price = value("price");
  const paymentValue = value("payment");
  const pin = value("pin");
  const insurance = postedInsurance(data);
  if (insurance === null) return null;
  const quoteVersion = value("quoteVersion");
  if (startDate && !DATE.test(startDate)) return null;
  if (quoteVersion && !isQuoteVersion(quoteVersion)) return null;
  if (pin && !PIN.test(pin)) return null;
  let payment: PaymentChoice | null = null;
  if (paymentValue) {
    payment = parsePaymentChoice(paymentValue);
    if (!payment) return null;
    if (!DATE.test(startDate) || !DATE.test(endDate) || endDate < startDate || !PRICE.test(price)) return null;
    if (payment === "later" && pin && insurance.includeInsurance !== true && !insurance.feeSelections?.length) return null;
  } else if (endDate || price) {
    return null;
  }
  const priceChange = postedPriceChange(data, payment);
  if (priceChange === null) return null;
  const offerId = payment ? postedOffer(data) : undefined;
  if (offerId === null) return null;
  const confirmedDuplicateIds = confirmedDuplicates(data);
  if (!confirmedDuplicateIds) return null;
  return {
    organizationId,
    siteId,
    fullName,
    phone: phone || null,
    email: email || null,
    planId,
    startDate: startDate || null,
    endDate: payment ? endDate : null,
    price: payment ? price : null,
    payment,
    pin: payment === "later" && insurance.includeInsurance !== true && !insurance.feeSelections?.length ? null : pin || null,
    ...(payment ? insurance : {}),
    idempotencyKey,
    confirmedDuplicateIds,
    ...(payment && quoteVersion ? { quoteVersion } : {}),
    ...(priceChange ? { priceChange } : {}),
    ...(offerId ? { offerId } : {}),
  };
}

export function registerCollectBody(fields: RegisterCollectFields): Record<string, unknown> {
  return {
    siteId: fields.siteId,
    fullName: fields.fullName,
    planId: fields.planId,
    ...(fields.phone ? { phone: fields.phone } : {}),
    ...(fields.email ? { email: fields.email } : {}),
    ...(fields.startDate ? { startDate: fields.startDate } : {}),
    ...(fields.payment ? { endDate: fields.endDate, price: fields.price, payment: fields.payment } : {}),
    ...(fields.pin ? { pin: fields.pin } : {}),
    ...(fields.quoteVersion ? { quoteVersion: fields.quoteVersion } : {}),
    ...(fields.includeInsurance === undefined ? {} : { includeInsurance: fields.includeInsurance }),
    ...(fields.insuranceVersion ? { insuranceVersion: fields.insuranceVersion } : {}),
    ...feeFields(fields),
    ...(fields.priceChange ? { priceChange: fields.priceChange } : {}),
    ...(fields.offerId ? { offerId: fields.offerId } : {}),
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

export function registerPinRequired(input: {
  cashPinRequired: boolean;
  recoveryCode?: string;
  recovery?: ReturnType<typeof cashRecovery>;
  planPrice: string | null;
  payment?: PaymentChoice | null;
}): boolean {
  if (input.recovery === "permission") return false;
  if (input.payment === "later") return false;
  if (input.planPrice === null || input.planPrice === "0.00") return false;
  return input.cashPinRequired || input.recoveryCode === "CASH_CODE_REQUIRED";
}

export type RegistrationDenial = "access" | "cash" | "price";

export function registerCollectFailureMessage(failure: CustomerFailure, code?: string, denial: RegistrationDenial = "access"): string {
  const priceRefusal = priceChangeRefusal({ failure, code }, denial === "price");
  if (priceRefusal) return priceRefusal;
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
    case "not-found": return REGISTRATION_INACCESSIBLE_MESSAGE;
    case "organization-inactive": return "Cette salle est en lecture seule tant qu’elle n’est pas active.";
    case "conflict": return "Cette inscription est en conflit avec les fiches actuelles du membre ou de la formule.";
    case "contract-error": return "Le service a renvoyé une réponse inattendue pour cette inscription.";
    default: return "L’inscription est temporairement indisponible. Réessayez la même opération pour vérifier son résultat.";
  }
}
