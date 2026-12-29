"use server";

import { revalidatePath } from "next/cache";
import { redirect, RedirectType } from "next/navigation";

import { createCustomerApiRequester } from "@/lib/api/customer-api";
import { parsePlanForm, validateMembershipPlan, type MembershipPlan } from "./contracts";

export interface PlanFormState { savedHref?: string; refreshOnClose?: boolean; message: string | null }
export type PlanFormAction = (state: PlanFormState, data: FormData) => Promise<PlanFormState>;

const failureMessage = (failure: string): string => {
  switch (failure) {
    case "unauthenticated": return "Votre session est terminée. Reconnectez-vous.";
    case "forbidden": return "Seul un propriétaire peut gérer les formules de cette salle.";
    case "validation": return "Vérifiez les informations de la formule, puis réessayez.";
    case "not-found": return "Cette formule n’est pas disponible dans la salle sélectionnée.";
    case "organization-inactive": return "Cette salle est en lecture seule tant qu’elle n’est pas active.";
    case "conflict": return "Cette modification est en conflit avec les formules actuelles.";
    case "uncertain-mutation": return "Nous n’avons pas pu confirmer l’enregistrement de la formule. Rechargez les formules avant de réessayer.";
    case "contract-error": return "Le service a renvoyé une réponse inattendue pour cette formule.";
    default: return "Les formules sont temporairement indisponibles. Réessayez dans un instant.";
  }
};

function value(data: FormData, key: string): string {
  const item = data.get(key);
  return typeof item === "string" ? item.trim() : "";
}

export async function createPlanAction(_state: PlanFormState, data: FormData): Promise<PlanFormState> {
  const organizationId = value(data, "organizationId");
  const form = parsePlanForm(data);
  if (!form.ok) return { message: form.priceError ?? "Saisissez un nom, une durée, un prix, une devise et un statut valides." };

  const result = await createCustomerApiRequester().mutate<MembershipPlan>({
    path: "/membership-plans",
    organizationId,
    method: "POST",
    body: form.payload,
    validateResponse: validateMembershipPlan,
  });
  if (!result.ok) return { message: failureMessage(result.failure) };
  if (result.data.organizationId.toLowerCase() !== result.organizationId) {
    return { message: failureMessage("uncertain-mutation") };
  }

  revalidatePath("/dashboard/plans");
  if (data.get("inDialog") === "true") return { message: null, savedHref: `/dashboard/plans/${encodeURIComponent(result.data.id)}?organization=${encodeURIComponent(result.organizationId)}` };
  redirect(`/dashboard/plans?organization=${encodeURIComponent(result.organizationId)}&created=${encodeURIComponent(result.data.id)}`, RedirectType.replace);
}

export async function updatePlanAction(_state: PlanFormState, data: FormData): Promise<PlanFormState> {
  const organizationId = value(data, "organizationId");
  const planId = value(data, "planId");
  const form = parsePlanForm(data);
  if (!form.ok) return { message: form.priceError ?? "Saisissez des informations de formule valides." };
  if (!planId) return { message: "Saisissez des informations de formule valides." };

  const result = await createCustomerApiRequester().mutate<MembershipPlan>({
    path: `/membership-plans/${planId}`,
    organizationId,
    method: "PATCH",
    body: form.payload,
    validateResponse: validateMembershipPlan,
  });
  if (!result.ok) return { message: failureMessage(result.failure) };
  if (result.data.organizationId.toLowerCase() !== result.organizationId || result.data.id.toLowerCase() !== planId.toLowerCase()) {
    return { message: failureMessage("uncertain-mutation") };
  }

  const savedHref = `/dashboard/plans/${encodeURIComponent(result.data.id)}?organization=${encodeURIComponent(result.organizationId)}`;
  if (data.get("inDialog") === "true") return { message: null, savedHref, refreshOnClose: true };
  revalidatePath("/dashboard/plans");
  revalidatePath(`/dashboard/plans/${planId}`);
  redirect(savedHref);
}
