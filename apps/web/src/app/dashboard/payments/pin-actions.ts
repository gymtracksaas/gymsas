"use server";

import { revalidatePath } from "next/cache";
import { requestCustomerApi, type CustomerApiResult } from "@/lib/api/customer-api";
import type { MeContextOrganization } from "@/lib/api/me-context";

type PinOutcome<T> = { ok: true; data: T } | { ok: false; message: string };

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const invalid: PinOutcome<never> = { ok: false, message: "Données invalides. Rechargez la page." };
const ownerActive = (organization: MeContextOrganization) =>
  organization.status === "active" && organization.role === "owner";

function outcome<T>(result: CustomerApiResult<T>): PinOutcome<T> {
  if (result.ok) return { ok: true as const, data: result.data };
  const messages: Record<string, string> = {
    FORBIDDEN: "Seul un propriétaire peut modifier ce réglage.",
  };
  return {
    ok: false as const,
    message: messages[result.code ?? ""] ??
      (result.failure === "uncertain-mutation"
        ? "Le résultat est inconnu. Rechargez la page Équipe et vérifiez le réglage avant de réessayer."
        : "L’opération est indisponible. Vérifiez votre accès et réessayez."),
  };
}

export async function setCashPinPolicy(org: string, cashPinRequired: boolean) {
  if (typeof cashPinRequired !== "boolean") return invalid;
  const result = outcome(await requestCustomerApi({
    organizationId: org,
    authorizeOrganization: ownerActive,
    method: "PATCH",
    path: "/payments/cash-pin-policy",
    body: { cashPinRequired },
    validateResponse: value => {
      if (!value || typeof value !== "object") throw new Error("Invalid policy response");
      const row = value as Record<string, unknown>;
      if (typeof row.cashPinRequired !== "boolean") throw new Error("Invalid policy response");
      return { cashPinRequired: row.cashPinRequired };
    },
  }));
  if (result.ok) revalidatePath("/dashboard/staff");
  return result;
}

export async function resetStaffCashPin(org: string, staffMembershipId: string) {
  if (!UUID.test(org) || !UUID.test(staffMembershipId)) return invalid;
  return outcome(await requestCustomerApi({
    organizationId: org,
    authorizeOrganization: ownerActive,
    method: "POST",
    path: `/staff/${staffMembershipId.toLowerCase()}/cash-pin/reset`,
    validateResponse: value => {
      if (!value || typeof value !== "object") throw new Error("Invalid reset response");
      if ((value as Record<string, unknown>).reset !== true) throw new Error("Invalid reset response");
      return true;
    },
  }));
}
