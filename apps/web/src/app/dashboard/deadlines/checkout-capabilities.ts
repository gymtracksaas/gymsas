import type { MeContextOrganization } from "@/lib/api/me-context";
import { canCollectCash, canReadCashReceipts, canRenewWithCollect, canReverseCash, type Deadline } from "./contracts";

export interface CheckoutCapabilities {
  organizationId: string;
  canCollect: boolean;
  canViewReceipts: boolean;
  canRenew: boolean;
  canReverse: boolean;
  cashPinRequired: boolean;
  hasCashPin: boolean;
  siteTimeZones: Record<string, string>;
}

export function checkoutCapabilities(organization: MeContextOrganization): CheckoutCapabilities {
  const canRenew = canRenewWithCollect(organization);
  return {
    organizationId: organization.id,
    canCollect: canCollectCash(organization),
    canViewReceipts: canReadCashReceipts(organization),
    canRenew,
    canReverse: canReverseCash(organization),
    cashPinRequired: organization.cashPinRequired,
    hasCashPin: organization.hasCashPin,
    siteTimeZones: canRenew ? Object.fromEntries(organization.sites.map(site => [site.id.toLowerCase(), site.timezone])) : {},
  };
}

type CheckoutPeriodTarget = Pick<Deadline, "periodId" | "name" | "memberCode" | "memberNumber" | "site"> & Partial<Pick<Deadline, "membershipId" | "phone">>;
export type CheckoutTask = { kind: "code" } | { kind: "cash"; row: CheckoutPeriodTarget } | { kind: "renew"; row: RenewalTarget };
export type RenewalTarget = { membershipId: string; name: string; memberCode: string | null; memberNumber: string | null; site: string };
