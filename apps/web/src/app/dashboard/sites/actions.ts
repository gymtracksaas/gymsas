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
    return { status: "error", field: "name", message: "Enter a site name." };
  }
  if (typeof timezone !== "string" || !timezone.trim() || timezone.length > 50) {
    return { status: "error", field: "timezone", message: "Choose a valid time zone." };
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
      return { status: "error", message: "The save could not be confirmed. Refresh Sites to check the result.", refresh: true };
    }
    if (result.failure === "validation") {
      return { status: "error", field: "timezone", message: "Choose a valid time zone." };
    }
    return { status: "error", message: "The site could not be saved. Check your access and try again." };
  }
  revalidatePath("/dashboard/sites");
  return { status: "saved" };
}
