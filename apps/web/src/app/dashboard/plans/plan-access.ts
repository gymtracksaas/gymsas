import type { CustomerApiRequester, CustomerFailure } from "@/lib/api/customer-api";
import type { MeContextOrganization } from "@/lib/api/me-context";
import { resolveSelectedOrganization } from "@/app/dashboard/_lib/selected-organization";

import { validPlanUuid } from "./contracts";

export async function planWorkspace(
  organizationId: string | string[] | undefined,
  request?: CustomerApiRequester,
): Promise<{ organization: MeContextOrganization } | { failure: CustomerFailure }> {
  if (typeof organizationId !== "string" || !validPlanUuid(organizationId)) return { failure: "validation" };
  return resolveSelectedOrganization(organizationId, request);
}
