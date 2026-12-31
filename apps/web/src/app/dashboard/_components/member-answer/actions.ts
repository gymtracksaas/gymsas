"use server";
import { createCustomerApiRequester } from "@/lib/api/customer-api";
import {
  parseAnswers,
  parseAnswerState,
  type Answer,
  type Reason,
} from "./contracts";
export async function readMemberAnswers(
  org: string,
  member: string,
  offset = 0,
) {
  const r = await createCustomerApiRequester().lookup({
    organizationId: org,
    path: `/member-answers/${member}?offset=${offset}`,
    validateResponse: parseAnswers,
  });
  return r.ok
    ? { ok: true as const, data: r.data }
    : { ok: false as const, message: "Impossible de charger les réponses." };
}
export async function saveMemberAnswer(
  org: string,
  member: string,
  body: {
    id: string;
    answer: Answer;
    reason: Reason | null;
    note: string;
    confirmArchive: boolean;
    confirmRunningMembership: boolean;
  },
) {
  const r = await createCustomerApiRequester().mutate({
    method: "POST",
    organizationId: org,
    path: `/member-answers/${member}`,
    body,
    validateResponse: parseAnswerState,
  });
  return r.ok
    ? { ok: true as const, data: r.data }
    : {
        ok: false as const,
        message:
          r.code === "MEMBERSHIP_STILL_RUNNING"
            ? "Un abonnement est en cours. Confirmez explicitement son archivage."
            : r.failure === "uncertain-mutation"
              ? "Résultat incertain. Réessayez sans modifier les champs."
              : "Impossible d’enregistrer la réponse.",
        running: r.code === "MEMBERSHIP_STILL_RUNNING",
      };
}
export async function resolveMemberAnswer(
  org: string,
  member: string,
  id: string,
  archive: boolean,
  confirmRunningMembership: boolean,
) {
  const r = await createCustomerApiRequester().mutate({
    method: "POST",
    organizationId: org,
    path: `/member-answers/${member}/${id}/resolve`,
    body: { archive, confirmRunningMembership },
    validateResponse: parseAnswerState,
  });
  return r.ok
    ? { ok: true as const, data: r.data }
    : {
        ok: false as const,
        message:
          "Impossible de confirmer la décision. Vérifiez l’abonnement et réessayez.",
      };
}
