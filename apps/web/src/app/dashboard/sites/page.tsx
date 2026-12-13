import { Suspense } from "react";
import { ActionLink } from "@/components/actions";
import { AppScreen } from "@/components/app-screen";
import { PageHeader } from "@/components/page-header";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { createCustomerApiRequester, type CustomerApiResult } from "@/lib/api/customer-api";
import { DASHBOARD_EYEBROW } from "@/lib/ui/staff-shell";
import { WorkspaceScopeClear } from "../_components/dashboard-shell";
import { ListRowsSkeleton } from "../_components/loading-skeletons";
import { Skeleton } from "@/components/ui/skeleton";
import { WorkspaceShell } from "../_components/workspace-shell";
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
  if ("failure" in selection || typeof selection.organizationId !== "string") return <SitesUnavailable />;

  const requestedId = selection.organizationId.toLowerCase();
  const result = await request({
    path: "/sites",
    organizationId: requestedId,
    validateResponse: sitesResponse(requestedId),
    authorizeOrganization: organization => organization.role === "owner",
  });
  if (!result.ok) return <SitesUnavailable denied={result.failure === "forbidden"} />;
  const selected = result.organization;
  const organizationId = selected.id;
  const readOnly = selected.status !== "active";
  const sites = Promise.resolve(result);

  return (
    <WorkspaceShell organization={selected} workspace={result.workspace} trail={[{ label: "Sites" }]}>
      <SiteFormController key={organizationId} organizationId={organizationId}>
        <section id="sites-region" tabIndex={-1} aria-labelledby="sites-heading" className="flex flex-col gap-5">
          <PageHeader
            actions={readOnly ? null : <Suspense fallback={<Skeleton className="h-11 w-28" />}><AddSite sites={sites} /></Suspense>}
            description={readOnly ? "This organization is read-only." : (
              <Suspense fallback={siteCount(result.data.items.length)}><SiteCount sites={sites} /></Suspense>
            )}
            headingId="sites-heading"
            title="Sites"
          />

          <Suspense fallback={<ListRowsSkeleton label="Loading sites" />}>
            <SiteRows sites={sites} readOnly={readOnly} />
          </Suspense>
        </section>
      </SiteFormController>
    </WorkspaceShell>
  );
}

function SitesUnavailable({ embedded = false, denied = false }: { embedded?: boolean; denied?: boolean }) {
  return (
    <>
      <WorkspaceScopeClear />
      <AppScreen embedded={embedded}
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

type SitesData = Promise<CustomerApiResult<ReturnType<ReturnType<typeof sitesResponse>>>>;

function siteCount(count: number) {
  return `${count} ${count === 1 ? "site" : "sites"} in this organization`;
}

async function SiteCount({ sites }: { sites: SitesData }) {
  const result = await sites;
  return result.ok ? siteCount(result.data.items.length) : null;
}

async function AddSite({ sites }: { sites: SitesData }) {
    const result = await sites;
    if (!result.ok) return null;
    const { items, siteLimit } = result.data;
    if (items.length >= siteLimit) return <div className="flex items-center gap-2">
      <Button className="h-11 px-4" disabled type="button">Add site</Button>
      <SiteLimitDialog />
    </div>;
    return <SiteFormTrigger defaultTimezone={items[0]?.timezone ?? "Africa/Casablanca"} />;
}

async function SiteRows({ sites, readOnly }: { sites: SitesData; readOnly: boolean }) {
    const result = await sites;
    if (!result.ok) return <SitesUnavailable embedded denied={result.failure === "forbidden"} />;
    const { items } = result.data;
    const defaultTimezone = items[0]?.timezone ?? "Africa/Casablanca";
  return <Card className="gap-0 overflow-hidden rounded-2xl p-0">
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
      </Card>;
}
