import Link from "next/link";
import { createCustomerApiRequester } from "@/lib/api/customer-api";
import { createMembershipAction } from "../actions";
import { loadPrefilledCreation } from "../prefilled-creation";
import { memberChoiceLabel, workspaceHref } from "../navigation";
import { MembershipFailure, MembershipShell } from "./membership-state";
import { MembershipForm } from "./membership-form";
import { MEMBERSHIP_LINK } from "./membership-list";
import { membershipRefusalMessage } from "../workspace";

export async function PrefilledMembership(props: { organizationId: string; memberId: string; siteId: string; planQ: string }) {
  const result = await loadPrefilledCreation(createCustomerApiRequester(), props);
  if (!result.ok) return <MembershipFailure failure={result.failure} message={await membershipRefusalMessage(result.failure, props.organizationId, "create")} />;
  const { member, organization, plans } = result;
  const selectedMember = { id: member.id, name: memberChoiceLabel(member, organization.sites) };
  return <MembershipShell organizationId={props.organizationId} title="Create membership">
    <p className="text-slate-200">Create a membership for {member.firstName} {member.lastName}.</p>
    <form className="flex flex-wrap items-end gap-3" method="GET">
      <input name="organization" type="hidden" value={props.organizationId} />
      <input name="memberId" type="hidden" value={member.id} />
      <label className="text-sm text-slate-200" htmlFor="planQ">Find plan
        <input className="mt-1.5 block rounded-lg border border-slate-700 bg-slate-950 px-3 py-2.5" defaultValue={props.planQ} id="planQ" maxLength={100} name="planQ" />
      </label>
      <button className="rounded-lg bg-emerald-500 px-4 py-2.5 font-semibold text-slate-950" type="submit">Find plan</button>
    </form>
    {plans.length ? <MembershipForm action={createMembershipAction} organizationId={props.organizationId} siteId={member.siteId}
      sites={organization.sites} selectedMember={selectedMember} plans={plans} /> : <p>No matching active plans. Try another search or create an active plan.</p>}
    {result.hasMore ? <p className="text-sm text-slate-300">More than 100 plans match. Refine the search to find another plan.</p> : null}
    <Link className={MEMBERSHIP_LINK} href={workspaceHref(`/dashboard/members/${member.id}`, props.organizationId)}>Back to member</Link>
  </MembershipShell>;
}
