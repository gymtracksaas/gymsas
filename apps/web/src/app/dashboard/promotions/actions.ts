"use server";

import { createCustomerApiRequester, type CustomerApiMutationResult } from "@/lib/api/customer-api";
import { asRecord } from "../../../lib/record.ts";
import { isOfferId, offerChanges, type OfferChange, type OfferOutcome, type OfferTerms } from "./contracts.ts";

const FAILED_MESSAGE = "Rien n’a été enregistré. Réessayez dans un instant.";

function outcome(result: CustomerApiMutationResult<unknown>, conflict: string): OfferOutcome {
  if (result.ok) return { ok: true };
  const refused = (message: string, refresh = false): OfferOutcome => ({ ok: false, message, refresh });
  if (result.code === "OFFER_PRICE_INVALID") {
    return refused("Le prix d’une formule a changé : le nouveau prix ne serait plus entre 0 MAD et le prix normal. Fermez cette fenêtre, puis recommencez.", true);
  }
  switch (result.failure) {
    case "unauthenticated": return refused("Votre session est terminée. Reconnectez-vous. Rien n’a été enregistré.");
    case "forbidden": return refused("Seul le propriétaire de la salle peut gérer les promotions. Rien n’a été enregistré.");
    case "organization-inactive": return refused("Cette salle est en lecture seule. Rien n’a été enregistré.");
    case "validation": return refused("Ces informations ont été refusées. Vérifiez les dates et la réduction, puis réessayez.");
    case "not-found": return refused("Cette offre ou une de ses formules n’existe plus. Rien n’a été enregistré.", true);
    case "conflict": return refused(conflict, true);
    case "uncertain-mutation": return refused("Nous n’avons pas pu confirmer l’enregistrement. Vérifiez la liste des offres avant de réessayer.", true);
    default: return refused(FAILED_MESSAGE);
  }
}

export async function saveOfferAction(organizationId: string, offerId: string | null, terms: OfferTerms): Promise<OfferOutcome> {
  if ((offerId !== null && !isOfferId(offerId)) || !asRecord(terms)) return { ok: false, message: FAILED_MESSAGE, refresh: false };
  const { name, audience, reduction, amount, percentOff, startsOn, endsOn, planIds } = terms;
  const request = createCustomerApiRequester();
  const common = { organizationId, body: { name, audience, reduction, amount, percentOff, startsOn, endsOn, planIds } };
  const result = offerId === null
    ? await request.mutate({
      ...common, path: "/offers", method: "POST",
      validateResponse: (value) => {
        if (!isOfferId(asRecord(value)?.id)) throw new Error("Invalid created offer");
        return null;
      },
    })
    : await request.mutate({ ...common, path: `/offers/${offerId}`, method: "PUT", validateResponse: () => null });
  return outcome(result, "Cette offre est terminée. Elle ne peut plus être modifiée, mais vous pouvez la copier.");
}

export async function changeOfferAction(organizationId: string, offerId: string, change: OfferChange): Promise<OfferOutcome> {
  if (!isOfferId(offerId) || !offerChanges.includes(change)) return { ok: false, message: FAILED_MESSAGE, refresh: false };
  const request = createCustomerApiRequester();
  const common = { organizationId, validateResponse: () => null };
  const result = change === "delete"
    ? await request.mutate({ ...common, path: `/offers/${offerId}`, method: "DELETE" })
    : await request.mutate({
      ...common, path: `/offers/${offerId}/state`, method: "PUT", body: { state: change === "start" ? "active" : "ended" },
    });
  return outcome(result, change === "delete"
    ? "Cette offre est en cours ou a déjà servi : elle ne peut pas être supprimée. Vous pouvez seulement l’arrêter."
    : "Cette offre est déjà terminée. Vous pouvez la copier.");
}
