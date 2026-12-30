"use server";

import { createCustomerApiRequester, type CustomerFailure } from "@/lib/api/customer-api";
import {
  parseGymDetails,
  parseInsuranceSettings,
  type InsuranceSettings,
  UNCERTAIN_SAVE_MESSAGE,
  validateGymDetailsInput,
  type GymDetailsDraft,
  type SaveGymDetailsAction,
} from "./contracts.ts";

const FAILED_MESSAGE = "Rien n’a été enregistré. Réessayez dans un instant.";
const refusals: Partial<Record<CustomerFailure, string>> = {
  unauthenticated: "Votre session est terminée. Reconnectez-vous. Rien n’a été enregistré.",
  forbidden: "Seul le propriétaire de la salle peut modifier ces informations. Rien n’a été enregistré.",
  "organization-inactive": "Cette salle est en lecture seule. Rien n’a été enregistré.",
  validation: "Certaines informations ont été refusées. Vérifiez les champs, puis réessayez.",
};

export async function saveGymDetailsAction(
  organizationId: string,
  draft: GymDetailsDraft,
): ReturnType<SaveGymDetailsAction> {
  if (!draft || typeof draft !== "object") {
    return { ok: false, message: FAILED_MESSAGE };
  }
  const checked = validateGymDetailsInput({
    name: typeof draft.name === "string" ? draft.name : "",
    phone: typeof draft.phone === "string" ? draft.phone : "",
    address: typeof draft.address === "string" ? draft.address : "",
  });
  if (!checked.ok) {
    return { ok: false, field: checked.field, message: checked.message };
  }

  const result = await createCustomerApiRequester().mutate({
    path: "/gym-details",
    organizationId,
    method: "PATCH",
    body: checked.payload,
    validateResponse: parseGymDetails,
  });

  if (result.ok) return { ok: true, details: result.data };
  return {
    ok: false,
    message:
      result.failure === "uncertain-mutation"
        ? UNCERTAIN_SAVE_MESSAGE
        : refusals[result.failure] ?? FAILED_MESSAGE,
  };
}

export async function saveInsuranceAction(organizationId: string, body: unknown): Promise<
  { ok: true; settings: InsuranceSettings } | { ok: false; message: string; uncertain?: boolean }
> {
  let settings: InsuranceSettings;
  try {
    settings = parseInsuranceSettings(body);
  } catch {
    return { ok: false, message: "Indiquez un prix strictement positif et un type d’assurance valide." };
  }
  const result = await createCustomerApiRequester().mutate({
    path: "/gym-details/insurance",
    organizationId,
    method: "PATCH",
    body: settings,
    validateResponse: parseInsuranceSettings,
  });
  if (result.ok) return { ok: true, settings: result.data };
  return { ok: false, uncertain: result.failure === "uncertain-mutation", message: result.failure === "uncertain-mutation" ? UNCERTAIN_SAVE_MESSAGE : refusals[result.failure] ?? FAILED_MESSAGE };
}
