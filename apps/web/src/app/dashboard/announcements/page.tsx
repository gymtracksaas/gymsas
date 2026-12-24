import Link from "next/link";
import { cookies } from "next/headers";
import { AppScreen } from "@/components/app-screen";
import { PageHeader } from "@/components/page-header";
import { Pagination } from "@/components/pagination";
import { createCustomerApiRequester } from "@/lib/api/customer-api";
import { SESSION_REVISION_COOKIE } from "@/lib/auth/session-revision";
import { WorkspaceScopeClear } from "../_components/dashboard-shell";
import { WorkspaceShell } from "../_components/workspace-shell";
import { WorkspaceRefusal, resolveRefusedWorkspace } from "../_components/workspace-refusal";
import { selectedOwnerRead } from "../_lib/selected-organization";
import { historyPage, pageSize } from "./contracts";
import { AnnouncementEditor } from "./editor";

export default async function AnnouncementsPage({ searchParams }: {
  searchParams: Promise<{ organization?: string | string[]; offset?: string | string[] }>;
}) {
  const params = await searchParams;
  const offset = typeof params.offset === "string" && /^\d{1,6}$/.test(params.offset)
    ? Math.min(Number(params.offset), 100000) : 0;
  const request = createCustomerApiRequester();
  const selection = await selectedOwnerRead(params.organization, "/dashboard/announcements", request,
    organizationId => request({
      path: `/announcements/history?limit=${pageSize}&offset=${offset}`, organizationId,
      validateResponse: value => historyPage(value, offset),
    }));
  if ("failure" in selection) {
    if (selection.failure === "forbidden") {
      const refused = await resolveRefusedWorkspace(params.organization, request, selection);
      if (refused) {
        return <WorkspaceRefusal organization={refused.organization} workspace={refused.workspace} page="announcements" title="Annonces indisponibles" lang="fr-MA" />;
      }
    }
    return (
      <>
        <WorkspaceScopeClear />
        <AppScreen title="Annonces indisponibles" eyebrow="GymTrack"
          lead={selection.failure === "forbidden" ? "Cette page est réservée au propriétaire." : "Veuillez réessayer plus tard."}>
          <Link href="/dashboard" prefetch={false}>Retour au tableau de bord</Link>
        </AppScreen>
      </>
    );
  }
  const { organization, organizationId, result } = selection;
  const revision = (await cookies()).get(SESSION_REVISION_COOKIE)?.value ?? null;
  const href = (start: number) => `/dashboard/announcements?organization=${organizationId}&offset=${start}`;
  return (
    <WorkspaceShell organization={organization} workspace={result.workspace} trail={[{ label: "Annonces" }]}>
      <PageHeader title="Annonces" description="Publiez un message dans la cloche de toute l’équipe, de certains sites, de certains rôles ou de personnes choisies." />
      <AnnouncementEditor key={JSON.stringify([organizationId, revision])} organizationId={organizationId}
        sites={organization.sites.map(({ id, name }) => ({ id, name }))} organizationName={organization.name} revision={revision} items={result.data.items} />
      {offset > 0 || result.data.hasMore ? (
        <Pagination appearance="operational" label="Historique des annonces"
          previous={offset > 0 ? href(Math.max(0, offset - pageSize)) : null}
          next={result.data.hasMore && offset + pageSize <= 100000 ? href(offset + pageSize) : null} />
      ) : null}
    </WorkspaceShell>
  );
}
