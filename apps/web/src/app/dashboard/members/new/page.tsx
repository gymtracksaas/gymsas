import Link from "next/link";
import { redirect } from "next/navigation";

import { ActionLink } from "@/components/actions";
import { Card } from "@/components/ui/card";
import { getMeContext } from "@/lib/api/me-context";
import { createMemberAction } from "../actions";
import { canCreateMember, customRoleAllows } from "../contracts";
import { MemberForm } from "../_components/member-form";
import { prefillFromParams, type MemberPrefillParams } from "../../_lib/member-prefill";
import { MemberFailure } from "../_components/member-state";
import { MembersWorkspace } from "../_components/members-workspace";
import { selectedOrganization } from "@/app/dashboard/_lib/selected-organization";

export const dynamic = "force-dynamic";

export default async function NewMemberPage({ searchParams }: { searchParams: Promise<MemberPrefillParams & { organization?: string | string[] }> }) {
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
  const workspace = {
    user: result.context.user,
    organization,
    organizationCount: result.context.organizations.length,
    platformAdmin: result.context.platformAdmin,
  };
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
      ? "Cette salle est en lecture seule tant qu’elle n’est pas active."
      : lacksCreateGrant
        ? "Ce rôle ne permet pas de créer un membre."
        : "Aucun site actif autorisé n’est disponible pour créer un membre."
    : null;
  const listHref = `/dashboard/members?organization=${encodeURIComponent(organization.id)}`;

  if (unavailableReason !== null) {
    return (
      <MembersWorkspace organization={organization} workspace={workspace}>
        <section aria-labelledby="new-member-state-heading" className="flex flex-col gap-3">
          <h1
            className="text-2xl font-semibold tracking-tight break-words sm:text-3xl"
            id="new-member-state-heading"
          >
            Création de membre indisponible
          </h1>
          <p className="max-w-3xl text-sm leading-relaxed text-muted-foreground">
            {unavailableReason}
          </p>
        </section>
        <Card className="gap-4 rounded-2xl p-5">
          <ActionLink emphasis="secondary" href={listHref}>
            Retour aux membres
          </ActionLink>
        </Card>
      </MembersWorkspace>
    );
  }

  return (
    <MembersWorkspace organization={organization} workspace={workspace} back={{ href: listHref, label: "Retour aux membres" }}>
      <section aria-labelledby="new-member-heading" className="flex flex-col gap-3">
        <h1
          className="text-2xl font-semibold tracking-tight break-words sm:text-3xl"
          id="new-member-heading"
        >
          Ajouter un membre
        </h1>
        <p className="max-w-3xl text-sm leading-relaxed text-muted-foreground">
          Les informations du membre sont enregistrées dans la salle et le site sélectionnés.
        </p>
      </section>

      <Card className="max-w-2xl gap-4 rounded-2xl p-5 sm:p-7">
        <MemberForm
          action={createMemberAction}
          organizationId={organization.id}
          isOwner={organization.role === "owner"}
          prefill={prefillFromParams(params)}
          sites={sites.map(({ id, name }) => ({ id, name }))}
        />
        <div>
          <Link
            className="inline-flex min-h-11 items-center text-sm font-semibold text-primary transition-colors hover:text-success-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background focus-visible:outline-none"
            href={listHref}
            prefetch={false}
          >
            Annuler
          </Link>
        </div>
      </Card>
    </MembersWorkspace>
  );
}
