import type { MembershipRead } from "../validity";
import { formatSiteDate } from "@/lib/format";
import { StatusPill } from "@/components/status";
import { STATUS_TONES } from "./membership-list";
import { membershipStatusLabel } from "../status-label";

export function MembershipValidityView({ membership }: { membership: MembershipRead }) {
  const { validity } = membership;
  return <div className="space-y-1 font-normal">
    <StatusPill label={membershipStatusLabel(validity.status)} tone={STATUS_TONES[validity.status]} />
    <p className="text-sm text-muted-foreground">Au {formatSiteDate(validity.localDate)} · {validity.timezone}. La date de fin est incluse.</p>
    <p className="text-sm text-muted-foreground">Statut enregistré : {membershipStatusLabel(membership.status)}.</p>
  </div>;
}
