"use server";

import { createCustomerApiRequester, type CustomerFailure } from "@/lib/api/customer-api";
import {
  parseSetupChecklistUpdateInput,
  parseSetupChecklistUpdateState,
  type SetupChecklistUpdateInput,
  type SetupChecklistUpdateResult,
} from "../../../_lib/setup-checklist";

const FAILED_MESSAGE = "Rien n’a été enregistré. Réessayez dans un instant.";
const UNCERTAIN_MESSAGE =
  "La connexion a été interrompue pendant l’enregistrement. Rechargez la page pour vérifier ce qui a été enregistré.";
const refusals: Partial<Record<CustomerFailure, string>> = {
  unauthenticated: "Votre session est terminée. Reconnectez-vous. Rien n’a été enregistré.",
  forbidden: "Seul le propriétaire de la salle peut modifier la liste de démarrage. Rien n’a été enregistré.",
  "organization-inactive": "Cette salle est en lecture seule. Rien n’a été enregistré.",
  validation: "Cette demande a été refusée. Réessayez.",
};

export async function updateSetupChecklistAction(
  organizationId: string,
  input: SetupChecklistUpdateInput,
): Promise<SetupChecklistUpdateResult> {
  const checked = parseSetupChecklistUpdateInput(input);
  if (!checked) return { ok: false, message: FAILED_MESSAGE };
  const result = await createCustomerApiRequester().mutate({
    path: "/setup-checklist",
    organizationId,
    method: "PATCH",
    body: checked,
    validateResponse: parseSetupChecklistUpdateState,
  });
  if (result.ok) return { ok: true, state: result.data };
  return {
    ok: false,
    message: result.failure === "uncertain-mutation" ? UNCERTAIN_MESSAGE : refusals[result.failure] ?? FAILED_MESSAGE,
  };
}
