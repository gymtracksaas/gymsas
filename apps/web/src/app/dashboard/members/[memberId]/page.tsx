import { Suspense } from "react";

import { ActionLink } from "@/components/actions";
import { PageHeader } from "@/components/page-header";
import { StatusPill } from "@/components/status";
import { Detail, DetailCard, DetailList, ReadOnlyNotice } from "../../_components/record-ui";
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

  return <MembersWorkspace organization={organization} workspace={result.workspace}>
    <CheckoutWorkspace capabilities={checkoutCapabilities(organization)}>
    <PageHeader
      actions={<>
        <CodeButton />
        {canEdit ? <ActionLink emphasis="primary" href={memberEditHref(member.id, result.organizationId)} scroll={false}>Modifier le membre</ActionLink> : null}
      </>}
      back={{ href: listHref, label: "Retour aux membres" }}
      headingId="member-heading"
      status={<>
        {member.memberNumber ? <span className="text-sm text-muted-foreground tabular-nums">{member.memberNumber}</span> : null}
        {" "}
        <StatusPill label={member.status === "active" ? "Actif" : "Inactif"} tone={member.status === "active" ? "positive" : "neutral"} />
      </>}
      title={memberName}
    />

    {organization.status !== "active" ? <ReadOnlyNotice>Cette salle est en lecture seule. Vous pouvez voir ce membre, mais pas le modifier.</ReadOnlyNotice> : null}

    <div className="grid items-start gap-5 xl:grid-cols-[22rem_minmax(0,1fr)]">
    <DetailCard>
      <ProfilePhoto editable={canEdit} id={member.id} kind="members" label={memberName} organizationId={result.organizationId} photoVersion={member.photoVersion} />
      <DetailList className="xl:grid-cols-1">
        <Detail label="Prénom">{member.firstName}</Detail>
        <Detail label="Nom">{member.lastName}</Detail>
        <Detail label="Téléphone">{member.phone ?? "Non renseigné"}</Detail>
        <Detail label="E-mail">{member.email ?? "Non renseigné"}</Detail>
        <Detail label="Site">{memberSiteName(organization, member.siteId)}</Detail>
      </DetailList>
    </DetailCard>

    <section aria-labelledby="member-memberships-title" className="flex min-w-0 flex-col gap-3">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h2 className="text-lg font-semibold" id="member-memberships-title">Abonnements</h2>
        {canCreateMembershipForMember ? <ActionLink emphasis="secondary" href={workspaceHref("/dashboard/memberships/new", result.organizationId, { memberId: member.id })} scroll={false}>Créer un abonnement</ActionLink> : null}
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
    </div>
    </CheckoutWorkspace>
  </MembersWorkspace>;
}
