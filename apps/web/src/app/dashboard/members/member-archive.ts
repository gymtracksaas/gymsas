import type { CustomerFailure } from "@/lib/api/customer-api";
import { MOROCCO_TIME_ZONE } from "../../../lib/format.ts";
import type { MembershipSummary } from "../_lib/membership-payment.ts";
import { MEMBER_GONE_MESSAGE, memberFailureMessage } from "./contracts.ts";

export type MemberArchiveResult =
  | { ok: true; archived: boolean }
  | { ok: false; message: string; outcomeUnknown?: true; stillRunning?: true; limitReached?: true };

export const ARCHIVE_UNCERTAIN_MESSAGE =
  "Nous n’avons pas pu confirmer la demande. Choisissez « Réessayer » : la même demande n’est enregistrée qu’une seule fois.";

export const MEMBERSHIP_STILL_RUNNING = "MEMBERSHIP_STILL_RUNNING";

export function archiveFailureMessage(failure: CustomerFailure, code?: string): string {
  if (failure === "forbidden") return "Vous n’avez pas le droit d’archiver ou de réactiver ce membre.";
  if (failure === "not-found") return MEMBER_GONE_MESSAGE;
  if (code === MEMBERSHIP_STILL_RUNNING) return "Ce membre a encore un abonnement en cours. Rien n’est enregistré pour le moment.";
  return memberFailureMessage(failure, code);
}

export function archivedOn(archivedAt: string, timeZone: string = MOROCCO_TIME_ZONE): string {
  return new Intl.DateTimeFormat("fr-MA", { timeZone, day: "2-digit", month: "2-digit", year: "numeric" }).format(new Date(archivedAt));
}

export function runningUntil(summary: MembershipSummary | null | undefined): string | null {
  return summary?.membershipStatus === "active" && summary.membershipEnded === false ? summary.membershipEndDate : null;
}
