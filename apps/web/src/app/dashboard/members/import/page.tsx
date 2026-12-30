import { redirect } from "next/navigation";

import { PageHeader } from "@/components/page-header";
import { getMeContext } from "@/lib/api/me-context";
import { selectedOrganization } from "@/app/dashboard/_lib/selected-organization";
import { WorkspaceRefusal } from "../../_components/workspace-refusal";
import { MembersWorkspace } from "../_components/members-workspace";
import { MemberFailure } from "../_components/member-state";
import { memberListHref, validUuid } from "../contracts";
import { MemberImportWorkspace } from "./_components/member-import-workspace";

export const dynamic = "force-dynamic";

interface SearchParams {
  organization?: string | string[];
  draft?: string | string[];
  result?: string | string[];
}

export default async function MemberImportPage({ searchParams }: { searchParams: Promise<SearchParams> }) {
  const params = await searchParams;
  const selection = await selectedOrganization(params.organization, "/dashboard/members/import");
  if ("failure" in selection) return <MemberFailure failure={selection.failure} />;
  if (typeof selection.organizationId !== "string" || !validUuid(selection.organizationId)) {
    return <MemberFailure failure="validation" />;
  }

  const me = await getMeContext();
  if (!me.ok) {
    if (me.reason === "unauthenticated") redirect("/login");
    if (me.reason === "forbidden") redirect("/no-access");
    return <MemberFailure failure="unavailable" />;
  }

  const selectedOrgId = selection.organizationId.toLowerCase();
  const organization = me.context.organizations.find(
    (item) => item.id.toLowerCase() === selectedOrgId,
  );
  if (!organization) return <MemberFailure failure="forbidden" />;

  const workspace = {
    user: me.context.user,
    organization,
    organizationCount: me.context.organizations.length,
    platformAdmin: me.context.platformAdmin,
  };
  const organizationId = organization.id;
  const backHref = memberListHref(organizationId);
  const initialDraftId = typeof params.draft === "string" && validUuid(params.draft)
    ? params.draft.toLowerCase()
    : null;
  const initialResultId = typeof params.result === "string" && validUuid(params.result)
    ? params.result.toLowerCase()
    : null;

  if (organization.role !== "owner") {
    return (
      <WorkspaceRefusal
        clearHref={backHref}
        organization={organization}
        workspace={workspace}
        page="members"
        title="Import réservé au propriétaire"
        message="Seul le propriétaire de la salle peut importer un fichier de membres."
      />
    );
  }

  if (organization.status !== "active") {
    return (
      <WorkspaceRefusal
        clearHref={backHref}
        organization={organization}
        workspace={workspace}
        page="members"
        title="Import indisponible"
        message="Cette salle est en lecture seule. Activez-la pour importer des membres."
      />
    );
  }

  return (
    <MembersWorkspace
      organization={organization}
      workspace={workspace}
      back={{ href: backHref, label: "Membres" }}
    >
      <PageHeader
        description="Téléchargez le modèle, importez un fichier CSV, XLSX ou XLS, puis associez vos colonnes avant la vérification."
        headingId="member-import-heading"
        title="Importer des membres"
      />
      <MemberImportWorkspace
        initialDraftId={initialDraftId}
        initialResultId={initialResultId}
        organizationId={organizationId}
        organizationName={organization.name}
        sites={organization.sites.map(({ id, name, timezone }) => ({ id, name, timezone }))}
      />
    </MembersWorkspace>
  );
}
