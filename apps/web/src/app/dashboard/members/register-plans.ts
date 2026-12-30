"use server";

import { cookies } from "next/headers";

import { createCustomerApiRequester } from "@/lib/api/customer-api";
import { SESSION_REVISION_COOKIE } from "@/lib/auth/session-revision";
import { PLAN_OPTIONS_LIMIT, registrationPlanOptionsValidator, type RegistrationPlanOption } from "./register-options";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export type RegistrationPlansResult =
  | { kind: "ready"; plans: RegistrationPlanOption[] }
  | { kind: "denied" }
  | { kind: "unavailable" };

export async function loadRegistrationPlans(organizationId: unknown, revision: unknown, withOffers = false): Promise<RegistrationPlansResult> {
  if (typeof organizationId !== "string" || !UUID.test(organizationId) || (revision !== null && typeof revision !== "string")) {
    return { kind: "denied" };
  }
  if (((await cookies()).get(SESSION_REVISION_COOKIE)?.value ?? null) !== revision) return { kind: "denied" };
  const result = await createCustomerApiRequester().lookup({
    path: `/membership-plans?limit=${PLAN_OPTIONS_LIMIT}&offset=0&isActive=true${withOffers === true ? "&include=offers" : ""}`,
    organizationId,
    validateResponse: registrationPlanOptionsValidator(organizationId),
  });
  if (result.ok) return { kind: "ready", plans: result.data };
  return result.failure === "unauthenticated" || result.failure === "forbidden" || result.failure === "organization-inactive"
    ? { kind: "denied" }
    : { kind: "unavailable" };
}
