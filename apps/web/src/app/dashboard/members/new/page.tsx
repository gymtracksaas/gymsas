import Link from "next/link";
import { redirect } from "next/navigation";

import { ActionLink } from "@/components/actions";
import { AppScreen } from "@/components/app-screen";
import { getMeContext } from "@/lib/api/me-context";
import { APP_EYEBROW } from "@/lib/ui/presentation";
import { createMemberAction } from "../actions";
import { canCreateMember, customRoleAllows } from "../contracts";
import { MemberForm } from "../_components/member-form";
import { MemberFailure, MemberShell } from "../_components/member-state";
import { selectedOrganization } from "../workspace";

export const dynamic = "force-dynamic";

export default async function NewMemberPage({ searchParams }: { searchParams: Promise<{ organization?: string | string[] }> }) {
  const params = await searchParams;
  const selection = await selectedOrganization(params.organization, "/dashboard/members/new");
  if ("failure" in selection) return <MemberFailure failure={selection.failure} />;
  if (typeof selection.organizationId !== "string") return <MemberFailure failure="validation" />;
  const organizationId = selection.organizationId;

  const result = await getMeContext();
  if (!result.ok) {
    if (result.reason === "unauthenticated") redirect("/login");
    if (result.reason === "forbidden") redirect("/no-access");
    return <MemberFailure failure="unavailable" />;
  }
  const organization = result.context.organizations.find((item) => item.id.toLowerCase() === organizationId.toLowerCase());
  if (!organization) return <MemberFailure failure="forbidden" />;
  const sites = organization.sites;
  // Direct-URL guard with the same capability the list link and the API
  // enforce: only an active context whose role carries members.create renders
  // the creation form. The create Server Action re-checks before dispatching,
  // so a permission revoked after this page loaded still fails truthfully on
  // submit and recovers on reload.
  // A write-only stored grant offers no form: creation needs the effective
  // members.create grant plus the read co-grant the API requires.
  const lacksCreateGrant =
    organization.role === "custom" &&
    !customRoleAllows(organization, "members.create");
  const unavailableReason = !canCreateMember(organization)
    ? organization.status !== "active"
      ? "This organization is read-only while it is not active."
      : lacksCreateGrant
        ? "This role does not include member creation."
        : "No active authorized site is available for member creation."
    : null;
  if (unavailableReason !== null) {
    return <AppScreen eyebrow={APP_EYEBROW} title="Member creation is unavailable" lead={unavailableReason} width="wide">
      <ActionLink emphasis="secondary" href={`/dashboard/members?organization=${encodeURIComponent(organization.id)}`}>Back to Members</ActionLink>
    </AppScreen>;
  }
  return <MemberShell organizationId={organization.id} title="Add a member">
    <div className="max-w-2xl rounded-2xl border border-slate-800 bg-slate-900 p-5 sm:p-7">
      <p className="mb-6 text-sm text-slate-300">Member details are saved in the selected organization and site.</p>
      <MemberForm action={createMemberAction} organizationId={organization.id} sites={sites.map(({ id, name }) => ({ id, name }))} />
      <div className="mt-5"><Link className="text-sm text-emerald-300 underline" href={`/dashboard/members?organization=${encodeURIComponent(organization.id)}`}>Cancel</Link></div>
    </div>
  </MemberShell>;
}
