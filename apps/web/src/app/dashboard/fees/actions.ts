"use server";

import { createCustomerApiRequester } from "@/lib/api/customer-api";
import { feeId, feeTerms, parseFee, type FeeTerms } from "./contracts.ts";

export async function saveFeeAction(organizationId: string, id: string | null, value: FeeTerms) {
  const terms = feeTerms(value);
  if (!terms || !feeId(organizationId) || (id !== null && !feeId(id))) return { ok: false as const, message: "Vérifiez le nom et le prix du frais." };
  const request = createCustomerApiRequester();
  const result = await request.mutate({
    organizationId, method: id === null ? "POST" : "PATCH", path: id === null ? "/fees" : `/fees/${id}`,
    body: terms, validateResponse: response => {
      const fee = parseFee(response, organizationId);
      if (id !== null && fee.id !== id) throw new Error("Frais différents");
      return fee;
    },
  });
  if (result.ok) return { ok: true as const, fee: result.data };
  if (result.failure === "forbidden") return { ok: false as const, message: "Seul le propriétaire peut gérer les frais." };
  if (result.failure === "organization-inactive") return { ok: false as const, message: "Cette salle est en lecture seule." };
  if (result.failure === "conflict") return { ok: false as const, message: "Le nom est déjà utilisé ou la limite de 20 frais actifs est atteinte." };
  if (result.failure === "uncertain-mutation") return { ok: false as const, message: "Résultat non confirmé. Rechargez la liste avant de recommencer." };
  return { ok: false as const, message: "Le frais n’a pas pu être enregistré. Vérifiez les informations et réessayez." };
}
