import type { MeContextOrganization } from "@/lib/api/me-context";
import { canCancelUnpaidMembership, canChangePrice, canCollectCash, canCorrectImportedCoverage, canReadCashReceipts, canRenewWithCollect, canRenewWithoutCollect, canReverseCash, canSettleMembershipWithCollect, canSettleMembershipWithoutCollect, type Deadline } from "./contracts";

export interface CheckoutCapabilities {
  organizationId: string;
  canCollect: boolean;
  canChangePrice: boolean;
  canViewReceipts: boolean;
  canRenew: boolean;
  canRenewWithCollect: boolean;
  canSettle: boolean;
  canSettleWithCollect: boolean;
  canReverse: boolean;
  canCancelUnpaid: boolean;
  canCorrectImport: boolean;
  cashPinRequired: boolean;
  hasCashPin: boolean;
  siteTimeZones: Record<string, string>;
}

export function checkoutCapabilities(organization: MeContextOrganization): CheckoutCapabilities {
  const canRenew = canRenewWithoutCollect(organization);
  const canSettle = canSettleMembershipWithoutCollect(organization);
  return {
    organizationId: organization.id,
    canCollect: canCollectCash(organization),
    canChangePrice: canChangePrice(organization),
    canViewReceipts: canReadCashReceipts(organization),
    canRenew,
    canRenewWithCollect: canRenew && canRenewWithCollect(organization),
    canSettle,
    canSettleWithCollect: canSettle && canSettleMembershipWithCollect(organization),
    canReverse: canReverseCash(organization),
    canCancelUnpaid: canCancelUnpaidMembership(organization),
    canCorrectImport: canCorrectImportedCoverage(organization),
    cashPinRequired: organization.cashPinRequired,
    hasCashPin: organization.hasCashPin,
    siteTimeZones: canRenew || canSettle ? Object.fromEntries(organization.sites.map(site => [site.id.toLowerCase(), site.timezone])) : {},
  };
}

type CheckoutPeriodTarget = Pick<Deadline, "periodId" | "name" | "memberCode" | "memberNumber" | "site"> & Partial<Pick<Deadline, "membershipId" | "phone">>;
export type CorrectionTarget = { paymentId: string; receiptNumber?: string; amountMinor: string; cancelled: boolean };
export type CheckoutTask =
  | { kind: "code" }
  | { kind: "cash"; row: CheckoutPeriodTarget }
  | { kind: "renew"; row: RenewalTarget }
  | { kind: "settle"; row: SettlementTarget };
export type RenewalTarget = { memberId: string; membershipId: string; name: string; memberCode: string | null; memberNumber: string | null; site: string };
export type SettlementTarget = RenewalTarget & { phone?: string | null };
