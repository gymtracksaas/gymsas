"use server";

import { requestCustomerApi } from "@/lib/api/customer-api";
import { message, record, safeId } from "../deadlines/checkout-response";

export type FeeTotalPage = { items: Array<{ id: string; name: string; totalMinor: string }>; hasMore: boolean };
export async function readFeeTotals(org: string, offset: number) {
  if (!safeId(org) || !Number.isSafeInteger(offset) || offset < 0) return { ok: false as const, message: "Informations incorrectes." };
  return message(await requestCustomerApi<FeeTotalPage>({
    organizationId: org, authorizeOrganization: organization => organization.role === "owner", path: `/fees/totals?limit=25&offset=${offset}`,
    validateResponse(value) {
      const row = record(value);
      if (!Array.isArray(row.items) || row.items.length > 25 || typeof row.hasMore !== "boolean") throw Error("Invalid fee totals");
      return { items: row.items.map(item => {
        const { id, name, totalMinor } = record(item);
        if (typeof id !== "string" || !safeId(id) || typeof name !== "string" || typeof totalMinor !== "string" || !/^\d+$/.test(totalMinor)) throw Error("Invalid fee total");
        return { id, name, totalMinor };
      }), hasMore: row.hasMore };
    },
  }));
}
