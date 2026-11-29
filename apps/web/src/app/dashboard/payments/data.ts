import "server-only";

import { requestCustomerApi } from "@/lib/api/customer-api";

import { canReadCashSummary } from "../deadlines/contracts";
import { canViewLedger, ledgerPage, ledgerQuery, type LedgerFilters } from "./contracts";
import { cashSummary, type CashSummary } from "./summary-contracts";

export const PAYMENTS_PATH = "/dashboard/payments";
export const LEDGER_PAGE_SIZE = 25;
export const DASHBOARD_DEADLINE_LIMIT = 6;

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
