import Link from "next/link";
import { redirect } from "next/navigation";

import { ActionLink } from "@/components/actions";
import { Card } from "@/components/ui/card";
import { getMeContext } from "@/lib/api/me-context";
import { DASHBOARD_EYEBROW } from "@/lib/ui/staff-shell";
import { createMemberAction } from "../actions";
import { canCreateMember, customRoleAllows } from "../contracts";
import { MemberForm } from "../_components/member-form";
import { MemberFailure } from "../_components/member-state";
import { MembersWorkspace } from "../_components/members-workspace";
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
  const listHref = `/dashboard/members?organization=${encodeURIComponent(organization.id)}`;
  const trail = [{ label: "Members", href: listHref }, { label: "Add a member" }];

  if (unavailableReason !== null) {
    return (
      <MembersWorkspace organization={organization} trail={trail}>
        <section aria-labelledby="new-member-state-heading" className="flex flex-col gap-3">
          <p className="text-xs font-semibold tracking-[0.2em] text-emerald-400 uppercase">
            {DASHBOARD_EYEBROW}
          </p>
          <h1
            className="text-3xl font-semibold tracking-tight break-words sm:text-4xl"
            id="new-member-state-heading"
          >
            Member creation is unavailable
          </h1>
          <p className="max-w-3xl text-[15px] leading-relaxed text-muted-foreground">
            {unavailableReason}
          </p>
        </section>
        <Card className="gap-4 rounded-2xl p-5">
          <ActionLink emphasis="secondary" href={listHref}>
            Back to Members
          </ActionLink>
        </Card>
      </MembersWorkspace>
    );
  }

  return (
    <MembersWorkspace organization={organization} trail={trail}>
      <section aria-labelledby="new-member-heading" className="flex flex-col gap-3">
        <p className="text-xs font-semibold tracking-[0.2em] text-emerald-400 uppercase">
          {DASHBOARD_EYEBROW}
        </p>
        <h1
          className="text-3xl font-semibold tracking-tight break-words sm:text-4xl"
          id="new-member-heading"
        >
          Add a member
        </h1>
        <p className="max-w-3xl text-[15px] leading-relaxed text-muted-foreground">
          Member details are saved in the selected organization and site.
        </p>
      </section>

      <Card className="max-w-2xl gap-4 rounded-2xl p-5 sm:p-7">
        <MemberForm
          action={createMemberAction}
          appearance="workspace"
          organizationId={organization.id}
          sites={sites.map(({ id, name }) => ({ id, name }))}
        />
        <div>
          <Link
            className="inline-flex min-h-11 items-center text-sm font-semibold text-emerald-300 transition-colors hover:text-emerald-200 focus-visible:ring-2 focus-visible:ring-emerald-300 focus-visible:ring-offset-2 focus-visible:ring-offset-background focus-visible:outline-none"
            href={listHref}
          >
            Cancel
          </Link>
        </div>
      </Card>
    </MembersWorkspace>
  );
}
