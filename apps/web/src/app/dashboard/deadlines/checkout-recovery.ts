import { cashCodeCopy, type CashCodeLocale } from "./cash-code-copy.ts";

export type CashRecovery = "invalid" | "required" | "locked" | "permission";

export type CashRecoveryNext = "focus-code" | "configure" | "wait" | "back-home";

export function cashRecovery(input: { code?: string; failure?: string }): CashRecovery | null {
  switch (input.code) {
    case "CASH_CODE_INVALID": return "invalid";
    case "CASH_CODE_REQUIRED": return "required";
    case "CASH_CODE_LOCKED": return "locked";
    case "FORBIDDEN": return "permission";
    case "REAUTH_REQUIRED": return null;
  }
  return input.failure === "forbidden" ? "permission" : null;
}

export function cashRecoveryMessage(recovery: CashRecovery, locale: CashCodeLocale): string {
  return cashCodeCopy[locale].recovery[recovery];
}

export function checkoutRetryNotice(refusal: { code?: string; failure?: string; message: string }, maybeRecorded: boolean): string {
  const recovery = cashRecovery(refusal);
  const notice = recovery ? cashRecoveryMessage(recovery, "fr") : refusal.message;
  return maybeRecorded ? `${notice} ${cashCodeCopy.fr.unconfirmed}` : notice;
}

export function cashRecoveryNext(recovery: CashRecovery): CashRecoveryNext {
  switch (recovery) {
    case "invalid": return "focus-code";
    case "required": return "configure";
    case "locked": return "wait";
    case "permission": return "back-home";
  }
}
