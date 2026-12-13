import "server-only";

import { contractNullableText, contractObject, requestAdminApi } from "@/lib/api/admin-client";

export async function getFirstOwner(
  organizationId: string,
  command?: "create" | "retry" | "reissue",
  body?: { name: string; email: string },
) {
  const path = `/admin/organizations/${encodeURIComponent(organizationId)}/first-owner`;
  const suffix = command && command !== "create" ? `/${command}` : "";
  const raw = await requestAdminApi<unknown>(path + suffix, command ? { method: "POST", body } : {});
  const record = contractObject(raw, "first Owner provisioning");
  const status = record.status;
  if (status !== "not_started" && status !== "claimed" && status !== "auth_pending" &&
      status !== "finalized" && status !== "failed" && status !== "reconciliation_required" && status !== "held") {
    throw new Error("Unexpected first Owner provisioning status");
  }
  return {
    status,
    failureCode: contractNullableText(record, "failureCode", "first Owner"),
    deliveryStatus: contractNullableText(record, "deliveryStatus", "first Owner"),
  };
}

export type FirstOwnerStatus = Awaited<ReturnType<typeof getFirstOwner>>;
