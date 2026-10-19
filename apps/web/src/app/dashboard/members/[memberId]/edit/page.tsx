import Link from "next/link";

import { ActionLink } from "@/components/actions";
import { AppScreen } from "@/components/app-screen";
import { requestCustomerApi } from "@/lib/api/customer-api";
import { APP_EYEBROW } from "@/lib/ui/presentation";
import { updateMemberAction } from "../../actions";
import { MemberForm } from "../../_components/member-form";
import { MemberFailure, MemberShell } from "../../_components/member-state";
import { canEditMemberSite, memberResponseValidator, validUuid, type Member } from "../../contracts";
import { selectedOrganization } from "../../workspace";

export const dynamic = "force-dynamic";

export default async function EditMemberPage({ params, searchParams }: {
  params: Promise<{ memberId: string }>;
  searchParams: Promise<{ organization?: string | string[] }>;
}) {
  const [{ memberId }, query] = await Promise.all([params, searchParams]);
  const selection = await selectedOrganization(query.organization, `/dashboard/members/${encodeURIComponent(memberId)}/edit`);
  if ("failure" in selection) return <MemberFailure failure={selection.failure} />;
  if (typeof selection.organizationId !== "string" || !validUuid(memberId)) return <MemberFailure failure="validation" />;

  const current = await requestCustomerApi<Member>({
    path: `/members/${memberId.toLowerCase()}`,
    organizationId: selection.organizationId,
    validateResponse: memberResponseValidator(selection.organizationId, memberId),
  });
  if (!current.ok) return <MemberFailure failure={current.failure} />;
  const member = current.data;
  const organization = current.organization;
  // Direct-URL guard with the same capability the API enforces: a permission
  // revoked after the list loaded lands here with a read-only screen, and the
  // update Server Action re-checks again before writing.
  const canEdit = canEditMemberSite(organization, member.siteId);
  if (!canEdit) return <AppScreen eyebrow={APP_EYEBROW} title="Member is read-only" lead="Your current organization or site access does not allow editing this member." width="wide">
    <ActionLink emphasis="secondary" href={`/dashboard/members/${member.id}?organization=${encodeURIComponent(current.organizationId)}`}>View member</ActionLink>
  </AppScreen>;

  const sites = organization.sites;

  return <MemberShell organizationId={current.organizationId} title="Edit member">
    <div className="max-w-2xl rounded-2xl border border-slate-800 bg-slate-900 p-5 sm:p-7">
      <p className="mb-6 text-sm text-slate-300">The organization and site stay unchanged. Empty contact fields clear their saved values.</p>
      <MemberForm action={updateMemberAction} organizationId={current.organizationId} sites={sites.map(({ id, name }) => ({ id, name }))} member={member} />
      <div className="mt-5"><Link className="text-sm text-emerald-300 underline" href={`/dashboard/members/${member.id}?organization=${encodeURIComponent(current.organizationId)}`}>Cancel</Link></div>
    </div>
  </MemberShell>;
}
