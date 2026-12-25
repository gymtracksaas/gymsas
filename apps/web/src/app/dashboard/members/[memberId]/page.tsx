import Link from "next/link";
import { Suspense } from "react";

import { Card } from "@/components/ui/card";
import { ProfilePhoto } from "../../_components/profile-photo";
import { createCustomerApiRequester } from "@/lib/api/customer-api";
import { canEditMemberSite, memberResponseValidator, memberEditHref, memberListHref, memberSiteName, validUuid, type Member, type MemberListFilters } from "../contracts";
import { MemberFailure } from "../_components/member-state";
import { WorkspaceRefusal, resolveRefusedWorkspace } from "../../_components/workspace-refusal";
import { canReadMembers, pageRefusalMessage } from "../../_lib/page-access";
import { MembershipRowsSkeleton } from "@/app/dashboard/_components/loading-skeletons";
import { MembersWorkspace } from "../_components/members-workspace";
import { selectedOrganization } from "@/app/dashboard/_lib/selected-organization";
import { MemberMemberships } from "../_components/member-memberships";
import { workspaceHref } from "../../memberships/navigation";
import { canCreateMembership, canReadMemberships } from "../../memberships/contracts";
import { checkoutCapabilities } from "../../deadlines/checkout-capabilities";
import { CheckoutWorkspace } from "../../deadlines/checkout-workspace";
import { CodeButton, RenewButton } from "../../deadlines/checkout-triggers";

export const dynamic = "force-dynamic";

export default async function MemberDetailPage({ params, searchParams }: {
  params: Promise<{ memberId: string }>;
  searchParams: Promise<MemberListFilters & { organization?: string | string[]; membershipOffset?: string | string[] }>;
}) {
  const [{ memberId }, query] = await Promise.all([params, searchParams]);
  const selection = await selectedOrganization(query.organization, `/dashboard/members/${encodeURIComponent(memberId)}`);
  if ("failure" in selection) return <MemberFailure failure={selection.failure} />;
  if (typeof selection.organizationId !== "string") return <MemberFailure failure="validation" />;
  if (!validUuid(memberId)) return <MemberFailure failure="not-found" />;
  const request = createCustomerApiRequester();
  const result = await request<Member>({
    path: `/members/${memberId.toLowerCase()}`,
    organizationId: selection.organizationId,
    authorizeOrganization: canReadMembers,
    validateResponse: memberResponseValidator(selection.organizationId, memberId),
  });
  if (!result.ok) {
    if (result.failure === "forbidden") {
      const refused = await resolveRefusedWorkspace(selection.organizationId, request, result);
      if (refused) {
        return <WorkspaceRefusal organization={refused.organization} workspace={refused.workspace} page="members" title="Membres indisponibles" message={pageRefusalMessage("members", refused.organization)} />;
      }
    }
    return <MemberFailure failure={result.failure} />;
  }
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

  const listHref = memberListHref(result.organizationId, query);
  const memberName = `${member.firstName} ${member.lastName}`;

  return <MembersWorkspace organization={organization} workspace={result.workspace} trail={[{ label: "Membres", href: listHref }, { label: memberName }]}>
    <CheckoutWorkspace capabilities={checkoutCapabilities(organization)}>
    <section aria-labelledby="member-heading" className="flex flex-col gap-3">
      <div className="flex flex-wrap items-center gap-x-3.5 gap-y-2">
        <h1 className="min-w-0 text-3xl font-semibold tracking-tight break-words sm:text-4xl" id="member-heading">
          {memberName}
        </h1>
        {member.memberNumber ? <span className="text-base text-muted-foreground tabular-nums">{member.memberNumber}</span> : null}
        <span className="inline-flex items-center rounded-full border border-border bg-card px-2.5 py-1 text-xs font-semibold tracking-wide text-foreground uppercase">
          {member.status === "active" ? "Actif" : "Inactif"}
        </span>
      </div>
      <p className="max-w-3xl text-[15px] leading-relaxed text-muted-foreground">
        Fiche du membre et abonnements liés.
      </p>
    </section>

    <Card className="max-w-3xl gap-5 rounded-2xl p-5 sm:p-7">
      <ProfilePhoto editable={canEdit} id={member.id} kind="members" label={memberName} organizationId={result.organizationId} photoVersion={member.photoVersion} />
      <dl className="grid gap-4 sm:grid-cols-2">
        <Detail label="Prénom" value={member.firstName} />
        <Detail label="Nom" value={member.lastName} />
        <Detail label="Téléphone" value={member.phone ?? "Non renseigné"} />
        <Detail label="E-mail" value={member.email ?? "Non renseigné"} />
        <Detail label="Site" value={memberSiteName(organization, member.siteId)} />
      </dl>
      {organization.status !== "active" ? <p className="rounded-lg border border-warning-border bg-warning/40 p-4 text-sm text-warning-foreground">Cette salle est en lecture seule. Vous pouvez voir ce membre, mais pas le modifier.</p> : null}
      <div className="flex flex-wrap gap-3">
        <CodeButton />
        {canEdit ? <Link className="inline-flex min-h-11 items-center rounded-lg bg-primary px-4 font-semibold text-primary-foreground transition-colors hover:bg-primary/90 focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background focus-visible:outline-none" href={memberEditHref(member.id, result.organizationId)} scroll={false} prefetch={false}>Modifier le membre</Link> : null}
        <Link className="inline-flex min-h-11 items-center rounded-lg border border-border px-4 no-underline font-medium transition-colors hover:bg-muted/50 focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background focus-visible:outline-none" href={listHref} prefetch={false}>Retour aux membres</Link>
      </div>
    </Card>

    <section aria-labelledby="member-memberships-title" className="flex flex-col gap-4">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <h2 className="text-base font-semibold" id="member-memberships-title">Abonnements</h2>
        {canCreateMembershipForMember ? <Link className="inline-flex min-h-11 items-center rounded-lg bg-primary px-4 font-semibold text-primary-foreground transition-colors hover:bg-primary/90 focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background focus-visible:outline-none"
          href={workspaceHref("/dashboard/memberships/new", result.organizationId, { memberId: member.id })} scroll={false}
          prefetch={false}
        >Créer un abonnement</Link> : null}
      </div>
      <Suspense fallback={<MembershipRowsSkeleton />}>
        {canReadMembershipsForMember
          ? <MemberMemberships
              request={request}
              organizationId={result.organizationId}
              memberId={member.id}
              offsetValue={query.membershipOffset}
              listFilters={query}
              rowAction={(membership) => (
                <RenewButton
                  membership={{
                    membershipId: membership.id,
                    name: memberName,
                    memberNumber: member.memberNumber,
                    site: site?.name ?? "",
                  }}
                />
              )}
            />
          : <p className="text-sm text-muted-foreground">Votre rôle ne permet pas de voir les abonnements de cette salle.</p>}
      </Suspense>
    </section>
    </CheckoutWorkspace>
  </MembersWorkspace>;
}

function Detail({ label, value }: { label: string; value: string }) {
  return <div className="min-w-0"><dt className="text-[11px] font-semibold tracking-[0.1em] text-muted-foreground uppercase">{label}</dt><dd className="mt-1 break-words text-sm text-foreground">{value}</dd></div>;
}
