"use server";
import { createCustomerApiRequester } from "@/lib/api/customer-api";
import { mutationResponse } from "./contracts";
export async function mutateSchedule(
  organizationId: string,
  operation: "settings" | "shifts" | "shifts/change" | "copy",
  body: Record<string, unknown>,
) {
  const path = {
    settings: "/staff-schedule/settings",
    shifts: "/staff-schedule/shifts",
    "shifts/change": "/staff-schedule/shifts/change",
    copy: "/staff-schedule/copy",
  }[operation];
  if (!path) return { ok: false as const, uncertain: false, message: "Opération inconnue." };
  const result = await createCustomerApiRequester().mutate({
    organizationId,
    path,
    method: "POST",
    body,
    validateResponse: mutationResponse,
  });
  return result.ok
    ? { ok: true as const }
    : {
        ok: false as const,
        uncertain: result.failure === "uncertain-mutation",
        message:
          result.failure === "uncertain-mutation"
            ? "Résultat incertain. Rechargez le planning avant de réessayer."
            : "Impossible de modifier le planning. Vérifiez les horaires et les autorisations.",
      };
}
