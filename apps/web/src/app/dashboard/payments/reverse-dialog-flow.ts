import { reverseCash } from "../deadlines/checkout-actions";
import { reverseValidationError } from "./contracts";

interface ReversalAttempt {
  readonly key: string;
  readonly reason: string;
  readonly pin: string | null;
}

export interface ReverseDialogState {
  attempt: ReversalAttempt | null;
  open: boolean;
  done: boolean;
  notice: string;
  pinDemanded: boolean;
}

export const initialReverseDialogState: ReverseDialogState = {
  attempt: null,
  open: false,
  done: false,
  notice: "",
  pinDemanded: false,
};

export function reverseDialogOpenToggled(state: ReverseDialogState, open: boolean, pending: boolean): ReverseDialogState {
  if (pending || (!open && state.attempt)) return state;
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
  | { kind: "uncertain"; notice: string; attempt: ReversalAttempt }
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
  lockedAttempt?: ReversalAttempt | null;
}): Promise<ReversalOutcome> {
  const attempt = args.lockedAttempt ?? { key: args.key, reason: args.reason.trim(), pin: args.pin };
  const invalid = args.lockedAttempt ? null : reverseValidationError(attempt.reason, attempt.pin, args.cashPinRequired);
  const uncertain = { kind: "uncertain", notice: CATCH_ALL_NOTICE, attempt } as const;
  if (invalid) return { kind: "invalid", notice: invalid };
  try {
    const result = await reverseCash(args.organizationId, attempt.key, args.paymentId, attempt.reason, attempt.pin);
    if (!result.ok) {
      if (result.uncertain || args.lockedAttempt) return uncertain;
      return result.code === "CASH_CODE_REQUIRED"
        ? { kind: "refused", notice: CODE_REQUIRED_NOTICE, pinDemanded: true }
        : { kind: "refused", notice: result.message, pinDemanded: false };
    }
    return { kind: "recorded", notice: RECORDED_NOTICE };
  } catch {
    return uncertain;
  }
}
