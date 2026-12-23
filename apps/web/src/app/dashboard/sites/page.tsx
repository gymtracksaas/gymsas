import { redirect } from "next/navigation";
import { ActionLink } from "@/components/actions";
import { AppScreen } from "@/components/app-screen";
import { PageHeader } from "@/components/page-header";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { createCustomerApiRequester } from "@/lib/api/customer-api";
import { SESSION_INVALIDATED_REAUTH_PATH } from "@/lib/api/workspace-bootstrap";
import { DASHBOARD_EYEBROW } from "@/lib/ui/staff-shell";
import { WorkspaceScopeClear } from "../_components/dashboard-shell";
import { WorkspaceShell } from "../_components/workspace-shell";
import { WorkspaceRefusal, resolveRefusedWorkspace } from "../_components/workspace-refusal";
import { selectedOrganization } from "@/app/dashboard/_lib/selected-organization";
import { sitesResponse } from "./contracts";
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
        return <WorkspaceRefusal organization={refused.organization} workspace={refused.workspace} page="sites" title="Sites are unavailable" />;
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
      <Button className="h-11 px-4" disabled type="button">Add site</Button>
      <SiteLimitDialog />
    </div>
  ) : (
    <SiteFormTrigger defaultTimezone={defaultTimezone} />
  );

  return (
    <WorkspaceShell organization={selected} workspace={result.workspace} trail={[{ label: "Sites" }]}>
      <SiteFormController key={organizationId} organizationId={organizationId}>
        <section id="sites-region" tabIndex={-1} aria-labelledby="sites-heading" className="flex flex-col gap-5">
          <PageHeader
            actions={addSiteAction}
            description={readOnly ? "This organization is read-only." : siteCount(items.length)}
            headingId="sites-heading"
            title="Sites"
          />

          <Card className="gap-0 overflow-hidden rounded-2xl p-0">
            {items.length === 0 ? (
              <p className="p-5 text-sm text-muted-foreground">No sites yet.</p>
            ) : (
              <ul className="divide-y divide-border">
                {items.map((site) => (
                  <li className="flex flex-wrap items-center justify-between gap-3 px-5 py-4" key={site.id}>
                    <div className="min-w-0">
                      <p className="font-medium break-words">{site.name}</p>
                      <p className="mt-1 text-sm text-muted-foreground">{site.timezone}</p>
                    </div>
                    {!readOnly ? <SiteFormTrigger defaultTimezone={defaultTimezone} site={site} /> : null}
                  </li>
                ))}
              </ul>
            )}
          </Card>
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
        title="Sites are unavailable"
        lead={denied ? "Only the organization owner can manage its sites." : "Sites could not be loaded. Try again from your dashboard."}
        width="wide"
      >
        <ActionLink emphasis="primary" href="/dashboard">Back to dashboard</ActionLink>
      </AppScreen>
    </>
  );
}

function siteCount(count: number) {
  return `${count} ${count === 1 ? "site" : "sites"} in this organization`;
}
