"use server";

import { revalidatePath } from "next/cache";
import { requestCustomerApi } from "@/lib/api/customer-api";
import { SITE_LIMIT_MESSAGE, siteResponse, type SiteFormState } from "./contracts";

export async function saveSiteAction(
  organizationId: string,
  siteId: string | null,
  _previous: SiteFormState,
  formData: FormData,
): Promise<SiteFormState> {
  const name = formData.get("name");
  const timezone = formData.get("timezone");
  if (typeof name !== "string" || typeof timezone !== "string" || !name.trim() ||
    name.length > 150 || !timezone.trim() || timezone.length > 50) {
    return { status: "error", message: "Enter a site name and a valid time zone." };
  }
  const result = await requestCustomerApi({
    path: siteId ? `/sites/${encodeURIComponent(siteId)}` : "/sites",
    organizationId,
    method: siteId ? "PATCH" : "POST",
    body: { name: name.trim(), timezone: timezone.trim() },
    validateResponse: siteResponse(organizationId, siteId ?? undefined),
    authorizeOrganization: (organization) => organization.role === "owner",
  });
  if (!result.ok) {
    if (result.code === "SITE_LIMIT_REACHED") {
      return { status: "error", message: SITE_LIMIT_MESSAGE, refresh: true };
    }
    if (result.failure === "uncertain-mutation") {
      return { status: "error", message: "The save could not be confirmed. Refresh Sites to check the result.", refresh: true };
    }
    if (result.failure === "validation") {
      return { status: "error", message: "Enter a site name and a valid time zone." };
    }
    return { status: "error", message: "The site could not be saved. Check your access and try again." };
  }
  revalidatePath("/dashboard/sites");
  return { status: "saved" };
}
