import Link from "next/link";
import { Suspense } from "react";

import { requestCustomerApi } from "@/lib/api/customer-api";
import { canEditMemberSite, memberResponseValidator, memberEditHref, validUuid, type Member } from "../contracts";
import { MemberFailure, MemberShell } from "../_components/member-state";
import { selectedOrganization } from "../workspace";
import { MemberMemberships } from "../_components/member-memberships";
import { workspaceHref } from "../../memberships/navigation";
import { canCreateMembership, canReadMemberships } from "../../memberships/contracts";

export const dynamic = "force-dynamic";

export default async function MemberDetailPage({ params, searchParams }: {
  params: Promise<{ memberId: string }>;
  searchParams: Promise<{ organization?: string | string[]; membershipOffset?: string | string[] }>;
}) {
  const [{ memberId }, query] = await Promise.all([params, searchParams]);
  const selection = await selectedOrganization(query.organization, `/dashboard/members/${encodeURIComponent(memberId)}`);
  if ("failure" in selection) return <MemberFailure failure={selection.failure} />;
  if (typeof selection.organizationId !== "string") return <MemberFailure failure="validation" />;
  if (!validUuid(memberId)) return <MemberFailure failure="not-found" />;
  const result = await requestCustomerApi<Member>({
    path: `/members/${memberId.toLowerCase()}`,
    organizationId: selection.organizationId,
    validateResponse: memberResponseValidator(selection.organizationId, memberId),
  });
  if (!result.ok) return <MemberFailure failure={result.failure} />;
  const member = result.data;
  const organization = result.organization;
  const canEdit = canEditMemberSite(organization, member.siteId);
  // Membership creation stays governed by its own memberships.create grant
  // (GYM-92): a Member update grant must never imply it. A custom role needs
  // the live membership capability (and the read co-grants the API requires),
  // so the control is offered only to a role that can actually create one.
  const canCreateMembershipForMember = member.status === "active" && (
    organization.role === "custom" ? canCreateMembership(organization) : canEdit);
  // The embedded membership list is a Membership read: a role without the
  // memberships.read grant is told so instead of being shown a failed fetch.
  const canReadMembershipsForMember = canReadMemberships(organization);
  const site = organization.sites.find((entry) => entry.id.toLowerCase() === member.siteId.toLowerCase());

  return <MemberShell organizationId={result.organizationId} title={`${member.firstName} ${member.lastName}`}>
    <div className="max-w-3xl rounded-2xl border border-slate-800 bg-slate-900 p-5 sm:p-7">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <p className="text-sm text-slate-300">Member details</p>
        <span className="rounded-full border border-slate-700 px-3 py-1 text-sm">{member.status}</span>
      </div>
      <dl className="mt-5 grid gap-4 sm:grid-cols-2">
        <Detail label="First name" value={member.firstName} />
        <Detail label="Last name" value={member.lastName} />
        <Detail label="Phone" value={member.phone ?? "Not provided"} />
        <Detail label="Email" value={member.email ?? "Not provided"} />
        <Detail label="Site" value={site?.name ?? "Authorized historical site"} />
      </dl>
      {organization.status !== "active" ? <p className="mt-6 rounded-lg border border-amber-800 bg-amber-950/40 p-4 text-sm text-amber-100">This organization is read-only. You can view this member but cannot change it.</p> : null}
      <div className="mt-7 flex flex-wrap gap-3">
        {canEdit ? <Link className="rounded-lg bg-emerald-500 px-4 py-2.5 font-semibold text-slate-950" href={memberEditHref(member.id, result.organizationId)}>Edit member</Link> : null}
        <Link className="rounded-lg border border-slate-700 px-4 py-2.5" href={`/dashboard/members?organization=${encodeURIComponent(result.organizationId)}`}>Back to Members</Link>
      </div>
    </div>
    <section aria-labelledby="member-memberships-title" className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <h2 className="text-xl font-semibold" id="member-memberships-title">Memberships</h2>
        {canCreateMembershipForMember ? <Link className="rounded-lg bg-emerald-500 px-4 py-2.5 font-semibold text-slate-950"
          href={workspaceHref("/dashboard/memberships/new", result.organizationId, { memberId: member.id })}>Create membership</Link> : null}
      </div>
      <Suspense fallback={<p role="status">Loading memberships…</p>}>
        {canReadMembershipsForMember
          ? <MemberMemberships organizationId={result.organizationId} memberId={member.id} offsetValue={query.membershipOffset} />
          : <p className="text-sm text-slate-300">Your role cannot read memberships in this organization.</p>}
      </Suspense>
    </section>
  </MemberShell>;
}

function Detail({ label, value }: { label: string; value: string }) {
  return <div><dt className="text-xs font-semibold uppercase tracking-wide text-slate-400">{label}</dt><dd className="mt-1 break-words text-sm text-slate-100">{value}</dd></div>;
}
