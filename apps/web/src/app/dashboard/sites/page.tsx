import { ActionLink } from "@/components/actions";
import { AppScreen } from "@/components/app-screen";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { requestCustomerApi } from "@/lib/api/customer-api";
import { DASHBOARD_EYEBROW } from "@/lib/ui/staff-shell";
import { WorkspaceScopeClear } from "../_components/dashboard-shell";
import { WorkspaceShell } from "../_components/workspace-shell";
import { selectedStaffOrganization } from "../staff/workspace";
import { sitesResponse } from "./contracts";
import { SiteFormDialog, SiteLimitDialog } from "./site-dialogs";

export default async function SitesPage({ searchParams }: {
  searchParams: Promise<{ organization?: string | string[] }>;
}) {
  const { organization } = await searchParams;
  const selection = await selectedStaffOrganization(organization, "/dashboard/sites");
  if ("failure" in selection || typeof selection.organizationId !== "string") return <SitesUnavailable />;

  const result = await requestCustomerApi({
    path: "/sites",
    organizationId: selection.organizationId,
    validateResponse: sitesResponse(selection.organizationId),
    authorizeOrganization: (organization) => organization.role === "owner",
  });
  if (!result.ok) return <SitesUnavailable denied={result.failure === "forbidden"} />;

  const { items, siteLimit } = result.data;
  const readOnly = result.organization.status !== "active";
  const atLimit = items.length >= siteLimit;
  const defaultTimezone = items[0]?.timezone ?? "Africa/Casablanca";

  return (
    <WorkspaceShell organization={result.organization} trail={[{ label: "Sites" }]}>
      <section aria-labelledby="sites-heading" className="flex flex-col gap-5">
        <header className="flex flex-wrap items-end justify-between gap-4">
          <div className="space-y-2">
            <p className="text-xs font-semibold tracking-[0.2em] text-primary uppercase">{DASHBOARD_EYEBROW}</p>
            <h1 className="text-3xl font-semibold tracking-tight sm:text-4xl" id="sites-heading">Sites</h1>
            <p className="text-sm text-muted-foreground">
              {readOnly ? "This organization is read-only." : `${items.length} ${items.length === 1 ? "site" : "sites"} in this organization`}
            </p>
          </div>
          {!readOnly ? (
            atLimit ? (
              <div className="flex items-center gap-2">
                <Button className="h-11 px-4" disabled type="button">Add site</Button>
                <SiteLimitDialog />
              </div>
            ) : <SiteFormDialog organizationId={result.organizationId} defaultTimezone={defaultTimezone} />
          ) : null}
        </header>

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
                  {!readOnly ? <SiteFormDialog organizationId={result.organizationId} defaultTimezone={defaultTimezone} site={site} /> : null}
                </li>
              ))}
            </ul>
          )}
        </Card>
      </section>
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
