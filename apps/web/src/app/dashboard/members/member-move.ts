import type { CustomerFailure } from "@/lib/api/customer-api";
import { MEMBER_GONE_MESSAGE, memberFailureMessage } from "./contracts.ts";

export interface MemberMove {
  fromSiteId: string;
  toSiteId: string;
  reason: string;
}

export type MemberMoveResult = { ok: true; siteId: string } | { ok: false; message: string; outcomeUnknown?: true };

export const MOVE_REASON_LIMIT = 500;

export const MOVE_UNCERTAIN_MESSAGE =
  "Nous n’avons pas pu confirmer le changement de site. Choisissez « Réessayer » : la même demande ne change le site qu’une seule fois.";

const PRIOR_ATTEMPT_WARNING = "Une tentative précédente a peut-être été enregistrée. Vérifiez la fiche du membre.";

export function moveFailureMessage(failure: CustomerFailure, code?: string): string {
  if (failure === "forbidden") return "Vous n’avez pas le droit de changer ce membre de site.";
  if (failure === "not-found") return MEMBER_GONE_MESSAGE;
  if (failure === "conflict" && code === "BUSINESS_CONFLICT") return "Ce membre a déjà changé de site. Rouvrez sa fiche.";
  if (failure === "validation") return "Vérifiez le nouveau site et le motif, puis réessayez.";
  return memberFailureMessage(failure, code);
}

export interface MoveAttempt {
  key: string;
  move: MemberMove;
  uncertain: boolean;
}

export function nextMoveAttempt(previous: MoveAttempt | null, move: MemberMove, createKey: () => string): MoveAttempt {
  return previous?.uncertain ? previous : { key: previous?.key ?? createKey(), move, uncertain: false };
}

export function moveNotice(result: Extract<MemberMoveResult, { ok: false }>, attempt: Pick<MoveAttempt, "uncertain">): string {
  return attempt.uncertain && !result.outcomeUnknown ? `${result.message} ${PRIOR_ATTEMPT_WARNING}` : result.message;
}
