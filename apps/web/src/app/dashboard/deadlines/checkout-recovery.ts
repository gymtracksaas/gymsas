import { MEMBER_GONE_MESSAGE } from "../members/contracts.ts";
import { cashCodeCopy } from "./cash-code-copy.ts";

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

export function cashRecoveryMessage(recovery: CashRecovery): string {
  return cashCodeCopy.recovery[recovery];
}

export function checkoutRetryNotice(refusal: { code?: string; failure?: string; message: string }, maybeRecorded: boolean): string {
  const recovery = cashRecovery(refusal);
  const notice = recovery ? cashRecoveryMessage(recovery) : refusal.message;
  if (maybeRecorded && refusal.failure === "not-found") return `${MEMBER_GONE_MESSAGE} ${cashCodeCopy.unconfirmed}`;
  return maybeRecorded ? `${notice} ${cashCodeCopy.unconfirmed}` : notice;
}

export function cashRecoveryNext(recovery: CashRecovery): CashRecoveryNext {
  switch (recovery) {
    case "invalid": return "focus-code";
    case "required": return "configure";
    case "locked": return "wait";
    case "permission": return "back-home";
  }
}
