import type { MembershipRead } from "../validity";
import { formatSiteDate } from "@/lib/format";
import { membershipStatusLabel } from "../status-label";

export function MembershipValidityView({ membership }: { membership: MembershipRead }) {
  const { validity } = membership;
  return <div className="space-y-2">
    <p className="font-semibold">{membershipStatusLabel(validity.status)}</p>
    <p className="text-sm text-muted-foreground">Au {formatSiteDate(validity.localDate)} · {validity.timezone}. La date de fin est incluse.</p>
    <p className="text-sm text-muted-foreground">Statut enregistré : {membershipStatusLabel(membership.status)}.</p>
  </div>;
}
