import type { InsuranceSummary } from "./insurance-contracts.ts";

export type ReminderDetails = {
  name: string;
  phone: string | null;
  siteId: string;
  summary: InsuranceSummary;
};

export function checkedInsurancePhone(
  shown: ReminderDetails,
  current: Omit<ReminderDetails, "summary"> & { due: boolean; summary?: InsuranceSummary },
) {
  if (!current.due || !current.summary || current.siteId !== shown.siteId
    || current.name !== shown.name || current.phone !== shown.phone
    || current.summary.status !== shown.summary.status
    || current.summary.endsOn !== shown.summary.endsOn
    || current.summary.nextStartsOn !== shown.summary.nextStartsOn) return null;
  return current.phone;
}
