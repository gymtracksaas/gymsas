import { redirect } from "next/navigation";
import { ActionLink } from "@/components/actions";
import { AppScreen } from "@/components/app-screen";
import { EmptyState } from "@/components/empty-state";
import { PageHeader } from "@/components/page-header";
import { Button } from "@/components/ui/button";
import { createCustomerApiRequester } from "@/lib/api/customer-api";
import { SESSION_INVALIDATED_REAUTH_PATH } from "@/lib/api/workspace-bootstrap";
import { formatCount } from "@/lib/ui/presentation";
import { DASHBOARD_EYEBROW } from "@/lib/ui/staff-shell";
import { WorkspaceScopeClear } from "../_components/dashboard-shell";
import { recordListClass } from "../_components/record-ui";
import { WorkspaceShell } from "../_components/workspace-shell";
import { WorkspaceRefusal, resolveRefusedWorkspace } from "../_components/workspace-refusal";
import { selectedOrganization } from "@/app/dashboard/_lib/selected-organization";
import { sitesResponse } from "./contracts";
import { ClosingTimeSetting } from "../cash-sessions/late-cash-panel";
import { SiteFormController, SiteFormTrigger, SiteLimitDialog } from "./site-dialogs";

export const dynamic = "force-dynamic";

export default async function SitesPage({ searchParams }: {
  searchParams: Promise<{ organization?: string | string[] }>;
}) {
  const { organization } = await searchParams;
  const request = createCustomerApiRequester();
  const selection = await selectedOrganization(organization, "/dashboard/sites", request);
  if ("failure" in selection) {
    if (selection.failure === "unauthenticated") redirect("/login");
    return <SitesUnavailable />;
  }
  if (typeof selection.organizationId !== "string") return <SitesUnavailable />;

  const requestedId = selection.organizationId.toLowerCase();
  const result = await request({
    path: "/sites",
    organizationId: requestedId,
    validateResponse: sitesResponse(requestedId),
    authorizeOrganization: organization => organization.role === "owner",
  });
  if (!result.ok) {
    if (result.failure === "unauthenticated") {
      redirect(result.code === "SESSION_INVALIDATED" ? SESSION_INVALIDATED_REAUTH_PATH : "/login");
    }
    if (result.failure === "forbidden") {
      const refused = await resolveRefusedWorkspace(requestedId, request, result);
      if (refused) {
        return <WorkspaceRefusal organization={refused.organization} workspace={refused.workspace} page="sites" title="Sites indisponibles" />;
      }
    }
    return <SitesUnavailable denied={result.failure === "forbidden"} />;
  }
  const selected = result.organization;
  const organizationId = selected.id;
  const readOnly = selected.status !== "active";
  const { items, siteLimit } = result.data;
  const defaultTimezone = items[0]?.timezone ?? "Africa/Casablanca";
  const addSiteAction = readOnly ? null : items.length >= siteLimit ? (
    <div className="flex items-center gap-2">
      <Button className="h-11 px-4" disabled type="button">Ajouter un site</Button>
      <SiteLimitDialog />
    </div>
  ) : (
    <SiteFormTrigger defaultTimezone={defaultTimezone} />
  );

  return (
    <WorkspaceShell organization={selected} workspace={result.workspace}>
      <SiteFormController canAdd={!readOnly && items.length < siteLimit} key={organizationId} organizationId={organizationId}>
        <section id="sites-region" tabIndex={-1} aria-labelledby="sites-heading" className="flex flex-col gap-5">
          <PageHeader
            actions={addSiteAction}
            description={readOnly ? "Cette salle est en lecture seule." : siteCount(items.length)}
            headingId="sites-heading"
            title="Sites"
          />

            {items.length === 0 ? (
              <EmptyState title="Aucun site pour le moment." />
            ) : (
              <ul className={recordListClass}>
                {items.map((site) => (
                  <li className="flex flex-wrap items-center justify-between gap-3 px-4 py-3.5 sm:px-5" key={site.id}>
                    <div className="min-w-0">
                      <p className="font-medium break-words">{site.name}</p>
                      <p className="mt-1 text-sm text-muted-foreground">{site.timezone}</p>
                    </div>
                    {!readOnly ? <><SiteFormTrigger defaultTimezone={defaultTimezone} site={site}/>{site.cashClosingTime?<ClosingTimeSetting organizationId={organizationId} siteId={site.id} time={site.cashClosingTime}/>:null}</> : null}
                  </li>
                ))}
              </ul>
            )}
        </section>
      </SiteFormController>
    </WorkspaceShell>
  );
}

function SitesUnavailable({ denied = false }: { denied?: boolean }) {
  return (
    <>
      <WorkspaceScopeClear />
      <AppScreen
        eyebrow={DASHBOARD_EYEBROW}
        title="Sites indisponibles"
        lead={denied ? "Seul un propriétaire peut gérer les sites de la salle." : "Les sites n’ont pas pu être chargés. Réessayez depuis votre tableau de bord."}
        width="wide"
      >
        <ActionLink emphasis="primary" href="/dashboard">Retour au tableau de bord</ActionLink>
      </AppScreen>
    </>
  );
}

function siteCount(count: number) {
  return `${formatCount(count, "site")} dans cette salle`;
}
