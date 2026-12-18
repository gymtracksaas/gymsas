"use server";

import { cookies } from "next/headers";

import { createCustomerApiRequester } from "@/lib/api/customer-api";
import { SESSION_REVISION_COOKIE } from "@/lib/auth/session-revision";
import { staffRolePageResponseValidator, type StaffRolePage } from "../roles/contracts";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export type StaffRoleOptionsResult =
  | { kind: "ready"; page: StaffRolePage }
  | { kind: "denied" }
  | { kind: "unavailable" };

export async function loadStaffRoleOptions(organizationId: unknown, revision: unknown): Promise<StaffRoleOptionsResult> {
  if (typeof organizationId !== "string" || !UUID.test(organizationId) || (revision !== null && typeof revision !== "string")) {
    return { kind: "denied" };
  }
  if (((await cookies()).get(SESSION_REVISION_COOKIE)?.value ?? null) !== revision) return { kind: "denied" };
  const result = await createCustomerApiRequester().lookup({
    path: "/staff-roles?limit=100&offset=0",
    organizationId,
    validateResponse: staffRolePageResponseValidator(organizationId, 100, 0),
  });
  if (result.ok) return { kind: "ready", page: result.data };
  return result.failure === "unauthenticated" || result.failure === "forbidden" || result.failure === "organization-inactive"
    ? { kind: "denied" }
    : { kind: "unavailable" };
}
