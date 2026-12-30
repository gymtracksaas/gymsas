import type { MembershipChanged } from "../_lib/membership-creation.ts";
import { replacePayment, returnCash, reverseCash } from "../deadlines/checkout-actions";
import { cashCodeCopy } from "../deadlines/cash-code-copy";
import { formatMad } from "../../../lib/format.ts";
import { reverseValidationError } from "./contracts";
import type { CashSource, CorrectionEffect, CorrectionReadOutcome, ReplacementBlock } from "./correction-contract.ts";

export type CorrectionCommand =
  | { kind: "cancel"; reason: string }
  | { kind: "return"; amountMinor: string; staffMembershipId: string; source: CashSource }
  | { kind: "replace"; planId: string; startDate: string; endDate: string; price: string; heldMinor: string };

interface CorrectionAttempt {
  readonly key: string;
  readonly command: CorrectionCommand;
  readonly pin: string | null;
}

export interface CorrectionState {
  attempt: CorrectionAttempt | null;
  notice: string;
  pinDemanded: boolean;
  pinDemandVersion: number;
  codeAsked: boolean;
  changed: boolean;
}

export const initialCorrectionState: CorrectionState = {
  attempt: null,
  notice: "",
  pinDemanded: false,
  pinDemandVersion: 0,
  codeAsked: false,
  changed: false,
};

export function correctionMayClose(state: CorrectionState, pending: boolean): boolean {
  return !pending && state.attempt === null;
}

export function correctionPinShown(state: CorrectionState, cashPinRequired: boolean): boolean {
  return state.attempt ? state.codeAsked : cashPinRequired || state.pinDemanded;
}

export function correctionPinDemandResolved(state: CorrectionState, codeSavedVersion = 0): boolean {
  return state.pinDemanded && codeSavedVersion > state.pinDemandVersion;
}

export function correctionPinSetupNeeded(state: CorrectionState, cashPinRequired: boolean, hasCashPin: boolean, codeSavedVersion = 0): boolean {
  if (!correctionPinShown(state, cashPinRequired)) return false;
  if (state.pinDemanded && codeSavedVersion <= state.pinDemandVersion) return true;
  return !hasCashPin;
}

const CODE_REQUIRED_NOTICE = cashCodeCopy.recovery.required;

export function correctionDisplayNotice(state: CorrectionState, codeSavedVersion = 0): string {
  if (correctionPinDemandResolved(state, codeSavedVersion) && state.notice === CODE_REQUIRED_NOTICE) {
    return cashCodeCopy.resume;
  }
  return state.notice;
}

type CorrectionOutcome =
  | { kind: "invalid"; notice: string }
  | { kind: "refused"; notice: string; pinDemanded: boolean }
  | { kind: "stale"; notice: string }
  | { kind: "uncertain"; notice: string; attempt: CorrectionAttempt }
  | { kind: "code"; notice: string; attempt: CorrectionAttempt; pinDemanded: boolean }
  | { kind: "changed"; change: MembershipChanged }
  | { kind: "recorded"; notice: string };

const CODE_REFUSALS = new Set(["CASH_CODE_INVALID", "CASH_CODE_REQUIRED", "CASH_CODE_LOCKED"]);

export function correctionRetry(state: CorrectionState, pin: string | null): CorrectionAttempt | null {
  return state.attempt && state.codeAsked ? { ...state.attempt, pin } : state.attempt;
}

export function correctionAnswered(state: CorrectionState, outcome: CorrectionOutcome, codeSavedVersion: number): CorrectionState {
  const pinDemanded = (outcome.kind === "refused" || outcome.kind === "code") && outcome.pinDemanded;
  return {
    attempt: outcome.kind === "uncertain" || outcome.kind === "code" ? outcome.attempt : null,
    notice: outcome.kind === "changed" ? "" : outcome.notice,
    pinDemanded: state.pinDemanded || pinDemanded,
    pinDemandVersion: pinDemanded ? codeSavedVersion : state.pinDemandVersion,
    codeAsked: outcome.kind === "code",
    changed: state.changed || outcome.kind === "recorded" || outcome.kind === "stale",
  };
}

export function correctionLoaded(state: CorrectionState, outcome: CorrectionReadOutcome, listedCancelled: boolean): CorrectionState {
  const cancelledElsewhere = !listedCancelled && outcome.result === "ready" && outcome.correction.payment.reversal !== null;
  return cancelledElsewhere ? { ...state, changed: true } : state;
}

const RECORDED_NOTICES: Record<CorrectionCommand["kind"], string> = {
  cancel: "Paiement annulé. Le reçu d’origine est conservé et marqué comme inversé.",
  return: "Argent rendu enregistré.",
  replace: "Paiement corrigé enregistré.",
};
const CATCH_ALL_NOTICE = "Réponse indisponible. Vérifiez le résultat en réessayant.";
const STALE_NOTICE = "La situation a changé. Vérifiez ce qui est affiché avant de recommencer.";
const REPLACE_STALE_NOTICE = "La situation a changé, ou un autre abonnement couvre déjà ces dates. Vérifiez ce qui est affiché avant de recommencer.";
const GONE_NOTICE = "Ce choix n’est plus disponible. Rien n’a été enregistré. Choisissez à nouveau.";

function correctionCommandError(command: CorrectionCommand, pin: string | null, pinShown: boolean): string | null {
  if (command.kind === "cancel") return reverseValidationError(command.reason, pin, pinShown);
  if (command.kind === "return" && !command.staffMembershipId) return "Choisissez la personne qui a rendu l’argent.";
  if (command.kind === "replace" && (!command.planId || !command.startDate || !command.endDate)) {
    return "Choisissez la formule et la date de début.";
  }
  return reverseValidationError("-", pin, pinShown);
}

function send(organizationId: string, paymentId: string, { command, key, pin }: CorrectionAttempt) {
  if (command.kind === "cancel") return reverseCash(organizationId, key, paymentId, command.reason, pin);
  if (command.kind === "return") {
    const { amountMinor, staffMembershipId, source } = command;
    return returnCash(organizationId, key, paymentId, { amountMinor, staffMembershipId, source }, pin);
  }
  const { planId, startDate, endDate, price, heldMinor } = command;
  return replacePayment(organizationId, key, paymentId, { planId, startDate, endDate, price, heldMinor }, pin);
}

export async function submitCorrection(args: {
  organizationId: string;
  paymentId: string;
  attempt: CorrectionAttempt;
  pinShown: boolean;
  retry: boolean;
}): Promise<CorrectionOutcome> {
  const { attempt, retry } = args;
  const { command } = attempt;
  const invalid = retry ? null : correctionCommandError(command, attempt.pin, args.pinShown);
  if (invalid) return { kind: "invalid", notice: invalid };
  const uncertain = { kind: "uncertain", notice: CATCH_ALL_NOTICE, attempt } as const;
  try {
    const result = await send(args.organizationId, args.paymentId, attempt);
    if (result.ok) {
      return "membershipChanged" in result.data
        ? { kind: "changed", change: result.data.membershipChanged }
        : { kind: "recorded", notice: RECORDED_NOTICES[command.kind] };
    }
    if (result.code === "BUSINESS_CONFLICT") return { kind: "stale", notice: command.kind === "replace" ? REPLACE_STALE_NOTICE : STALE_NOTICE };
    const pinDemanded = result.code === "CASH_CODE_REQUIRED";
    const notice = pinDemanded ? CODE_REQUIRED_NOTICE : result.message;
    if (retry && result.code && CODE_REFUSALS.has(result.code)) return { kind: "code", notice, attempt, pinDemanded };
    if (result.uncertain || retry) return uncertain;
    if (result.failure === "not-found") return { kind: "stale", notice: GONE_NOTICE };
    return { kind: "refused", notice, pinDemanded };
  } catch {
    return uncertain;
  }
}

export function effectText(effect: CorrectionEffect | null, cancelled: boolean, priceMinor: string | null): string {
  if (effect === "membership_cancelled") {
    return cancelled ? "L’abonnement a été annulé avec ce paiement. Le membre ne doit rien."
      : "L’abonnement est annulé avec ce paiement. Le membre ne doit rien.";
  }
  if (effect === "period_cancelled") {
    return cancelled ? "Le montant de cet abonnement a été annulé. L’abonnement est resté sur la fiche, sans montant."
      : "Le montant de cet abonnement est annulé. L’abonnement reste sur la fiche, sans montant.";
  }
  if (effect === "unpaid_again") {
    const amount = priceMinor ? ` : ${formatMad(priceMinor)}` : "";
    return cancelled ? `L’abonnement est redevenu non payé après l’annulation${amount}.`
      : `L’abonnement redevient non payé${amount} à encaisser.`;
  }
  return "Aucun abonnement ne change.";
}

export const blockTexts: Record<ReplacementBlock, string> = {
  paid_again: "Cet abonnement a déjà été payé à nouveau. Il n’y a rien à corriger.",
  member_inactive: "Ce membre est archivé ou inactif. Réactivez sa fiche avant de corriger le paiement.",
  has_amount: "Cet abonnement a déjà un autre montant. Encaissez ce montant depuis la fiche du membre.",
  dates_changed: "Les dates de cet abonnement ont changé depuis ce paiement. Enregistrez un nouveau paiement depuis la fiche du membre.",
  return_first: "Le membre a changé de site. Enregistrez d’abord l’argent rendu, puis corrigez le paiement.",
};
