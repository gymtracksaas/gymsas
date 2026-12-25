"use server";

import { revalidatePath } from "next/cache";
import { createCustomerApiRequester } from "@/lib/api/customer-api";
import { SITE_LIMIT_MESSAGE, siteResponse, type SiteFormState } from "./contracts";

export async function saveSiteAction(
  organizationId: string,
  siteId: string | null,
  _previous: SiteFormState,
  formData: FormData,
): Promise<SiteFormState> {
  const name = formData.get("name");
  const timezone = formData.get("timezone");
  if (typeof name !== "string" || !name.trim() || name.length > 150) {
    return { status: "error", field: "name", message: "Saisissez le nom du site." };
  }
  if (typeof timezone !== "string" || !timezone.trim() || timezone.length > 50) {
    return { status: "error", field: "timezone", message: "Choisissez un fuseau horaire valide." };
  }
  const result = await createCustomerApiRequester().mutate({
    path: siteId ? `/sites/${encodeURIComponent(siteId)}` : "/sites",
    organizationId,
    method: siteId ? "PATCH" : "POST",
    body: { name: name.trim(), timezone: timezone.trim() },
    validateResponse: siteResponse(organizationId, siteId ?? undefined),
  });
  if (!result.ok) {
    if (result.code === "SITE_LIMIT_REACHED") {
      return { status: "error", message: SITE_LIMIT_MESSAGE, refresh: true };
    }
    if (result.failure === "uncertain-mutation") {
      return { status: "error", message: "L’enregistrement n’a pas pu être confirmé. Actualisez les sites pour vérifier le résultat.", refresh: true };
    }
    if (result.failure === "validation") {
      return { status: "error", field: "timezone", message: "Choisissez un fuseau horaire valide." };
    }
    return { status: "error", message: "Le site n’a pas pu être enregistré. Vérifiez votre accès et réessayez." };
  }
  revalidatePath("/dashboard/sites");
  return { status: "saved" };
}
