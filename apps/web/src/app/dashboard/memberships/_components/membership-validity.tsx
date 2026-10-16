import type { MembershipRead } from "../validity";
import { membershipStatusLabel } from "../validity";

export function MembershipValidityView({ membership }: { membership: MembershipRead }) {
  const { validity } = membership;
  return <div className="space-y-2">
    <p className="font-semibold">{membershipStatusLabel(validity.status)}</p>
    <p className="text-sm text-slate-400">As of {validity.localDate} · {validity.timezone}. The end date is included.</p>
    <p className="text-sm text-slate-400">Recorded status: {membershipStatusLabel(membership.status)}.</p>
  </div>;
}
