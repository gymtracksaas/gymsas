import { reverseCash } from "../deadlines/checkout-actions";
import { reverseValidationError } from "./contracts";

export interface ReverseDialogState {
  open: boolean;
  done: boolean;
  notice: string;
  pinDemanded: boolean;
}

export const initialReverseDialogState: ReverseDialogState = {
  open: false,
  done: false,
  notice: "",
  pinDemanded: false,
};

export function reverseDialogOpenToggled(state: ReverseDialogState, open: boolean, pending: boolean): ReverseDialogState {
  if (pending) return state;
  if (!open) return { ...state, open: false, done: false, notice: "" };
  return { ...state, open: true };
}

export function reverseDialogPinShown(state: ReverseDialogState, cashPinRequired: boolean): boolean {
  return cashPinRequired || state.pinDemanded;
}

export function reversalPinSetupNeeded(state: ReverseDialogState, cashPinRequired: boolean, hasCashPin: boolean): boolean {
  return reverseDialogPinShown(state, cashPinRequired) && !hasCashPin;
}

export type ReversalOutcome =
  | { kind: "invalid"; notice: string }
  | { kind: "refused"; notice: string; pinDemanded: boolean }
  | { kind: "recorded"; notice: string };

const CODE_REQUIRED_NOTICE =
  "Un code de caisse à 4 chiffres est requis. Rouvrez cette fenêtre pour saisir votre code, ou configurez-le d’abord.";
const RECORDED_NOTICE = "Correction enregistrée. Le reçu d’origine est conservé et marqué comme inversé.";
const CATCH_ALL_NOTICE = "Réponse indisponible. Vérifiez le résultat en réessayant.";

export async function submitReversal(args: {
  organizationId: string;
  paymentId: string;
  key: string;
  reason: string;
  pin: string | null;
  cashPinRequired: boolean;
}): Promise<ReversalOutcome> {
  const invalid = reverseValidationError(args.reason, args.pin, args.cashPinRequired);
  if (invalid) return { kind: "invalid", notice: invalid };
  try {
    const result = await reverseCash(args.organizationId, args.key, args.paymentId, args.reason.trim(), args.pin);
    if (!result.ok) {
      return result.code === "CASH_CODE_REQUIRED"
        ? { kind: "refused", notice: CODE_REQUIRED_NOTICE, pinDemanded: true }
        : { kind: "refused", notice: result.message, pinDemanded: false };
    }
    return { kind: "recorded", notice: RECORDED_NOTICE };
  } catch {
    return { kind: "refused", notice: CATCH_ALL_NOTICE, pinDemanded: false };
  }
}
