import type { MeContextOrganization } from "@/lib/api/me-context";
import type { CashCodeLocale } from "./cash-code-copy";
import { canCollectCash, canReadCashReceipts, canRenewWithCollect, canReverseCash, type Deadline } from "./contracts";

export interface CheckoutCapabilities {
  organizationId: string;
  canCollect: boolean;
  canViewReceipts: boolean;
  canRenew: boolean;
  canReverse: boolean;
  cashPinRequired: boolean;
  hasCashPin: boolean;
  cashCodeLocale: CashCodeLocale;
  siteTimeZones: Record<string, string>;
}

export function checkoutCapabilities(organization: MeContextOrganization, cashCodeLocale: CashCodeLocale = "fr"): CheckoutCapabilities {
  const canRenew = canRenewWithCollect(organization);
  return {
    organizationId: organization.id,
    canCollect: canCollectCash(organization),
    canViewReceipts: canReadCashReceipts(organization),
    canRenew,
    canReverse: canReverseCash(organization),
    cashPinRequired: organization.cashPinRequired,
    hasCashPin: organization.hasCashPin,
    cashCodeLocale,
    siteTimeZones: canRenew ? Object.fromEntries(organization.sites.map(site => [site.id.toLowerCase(), site.timezone])) : {},
  };
}

type CheckoutPeriodTarget = Pick<Deadline, "membershipId" | "periodId" | "name" | "memberNumber" | "site">;
export type CheckoutTask = { kind: "code" } | { kind: "cash"; row: CheckoutPeriodTarget } | { kind: "renew"; row: RenewalTarget };
export type RenewalTarget = { membershipId: string; name: string; memberNumber: string | null; site: string };
