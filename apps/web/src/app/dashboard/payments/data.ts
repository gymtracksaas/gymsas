import "server-only";

import { createCustomerApiRequester, requestCustomerApi, type CustomerFailure } from "@/lib/api/customer-api";

import { canReadCashSummary } from "../deadlines/contracts";
import { staffPageResponseValidator, type StaffPage } from "../staff/contracts";
import { canViewLedger, ledgerPage, ledgerQuery, type LedgerFilters } from "./contracts";
import { cashSummary, type CashSummary } from "./summary-contracts";

export const PAYMENTS_PATH = "/dashboard/payments";
export const LEDGER_PAGE_SIZE = 25;

const STAFF_PAGE_SIZE = 100;
const STAFF_PAGE_CAP = 10;

export function listPayments(organizationId: string, filters: LedgerFilters, offset: number) {
  const query = ledgerQuery(filters, offset, LEDGER_PAGE_SIZE);
  return requestCustomerApi({
    path: `/payments?${query.toString()}`,
    organizationId,
    validateResponse: ledgerPage,
    authorizeOrganization: canViewLedger,
  });
}

export function loadCashSummary(organizationId: string) {
  return requestCustomerApi<CashSummary>({
    path: "/payments/summary",
    organizationId,
    validateResponse: cashSummary,
    authorizeOrganization: canReadCashSummary,
  });
}

export type LedgerAssistantsResult =
  | { ok: true; assistants: Array<{ authUserId: string; label: string }> }
  | { ok: false; failure: CustomerFailure };

export async function listLedgerAssistants(organizationId: string): Promise<LedgerAssistantsResult> {
  const request = createCustomerApiRequester();
  const assistants: Array<{ authUserId: string; label: string }> = [];
  let offset = 0;
  for (let page = 0; page < STAFF_PAGE_CAP; page += 1) {
    const result = await request<StaffPage>({
      path: `/staff?limit=${STAFF_PAGE_SIZE}&offset=${offset}`,
      organizationId,
      validateResponse: staffPageResponseValidator(organizationId, STAFF_PAGE_SIZE, offset),
      authorizeOrganization: (organization) => organization.role === "owner",
    });
    if (!result.ok) return { ok: false, failure: result.failure };
    for (const member of result.data.items) {
      assistants.push({
        authUserId: member.authUserId,
        label: member.displayName ?? member.contactEmail ?? member.authUserId,
      });
    }
    if (!result.data.hasMore) return { ok: true, assistants };
    offset += STAFF_PAGE_SIZE;
  }
  return { ok: true, assistants };
}
