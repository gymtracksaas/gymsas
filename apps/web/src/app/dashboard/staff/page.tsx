import { Pagination } from "@/components/pagination";
import { WorkspaceLink as Link } from "@/components/unsaved-changes";
import { ChevronRight } from "lucide-react";
import { cookies } from "next/headers";

import { EmptyState } from "@/components/empty-state";
import { PageHeader } from "@/components/page-header";
import { Card } from "@/components/ui/card";
import { createCustomerApiRequester } from "@/lib/api/customer-api";
import { SESSION_REVISION_COOKIE } from "@/lib/auth/session-revision";
import { StaffFailure } from "./_components/staff-state";
import { WorkspaceRefusal, resolveRefusedWorkspace } from "../_components/workspace-refusal";
import { AddStaffButton, AddStaffProvider } from "./_components/add-staff-dialog";
import { createStaffAction } from "./actions";
import { CashPinToggle } from "../payments/pin-controls";
import { staffDetailHref, staffPageResponseValidator, staffRowRoleLabel, staffRows, staffSiteAccessLabel, staffStateLabel, type StaffPage } from "./contracts";
import { selectedOrganization } from "@/app/dashboard/_lib/selected-organization";
import { WorkspaceShell } from "../_components/workspace-shell";

export const dynamic = "force-dynamic";
const LIMIT = 25;
const ROW_SITES = 2;
const MAX_OFFSET = 100_000;

interface SearchParams {
  organization?: string | string[];
  offset?: string | string[];
}

export default async function StaffPage({ searchParams }: { searchParams: Promise<SearchParams> }) {
  const params = await searchParams;
  const request = createCustomerApiRequester();
  const selection = await selectedOrganization(params.organization, "/dashboard/staff", request);
  if ("failure" in selection) return <StaffFailure failure={selection.failure} />;
  if (typeof selection.organizationId !== "string") return <StaffFailure failure="validation" />;

  const offsetRaw = typeof params.offset === "string" ? params.offset : "0";
  const offset = /^\d+$/.test(offsetRaw) ? Number(offsetRaw) : -1;
  if ((params.offset !== undefined && typeof params.offset !== "string") ||
      !Number.isSafeInteger(offset) || offset < 0 || offset > MAX_OFFSET) {
    return <StaffFailure failure="validation" />;
  }

  const result = await request<StaffPage>({
    path: `/staff?limit=${LIMIT}&offset=${offset}&excludeOwner=true`,
    organizationId: selection.organizationId,
    validateResponse: staffPageResponseValidator(selection.organizationId, LIMIT, offset),
  });
  if (!result.ok) {
    if (result.failure === "forbidden") {
      const refused = await resolveRefusedWorkspace(selection.organizationId, request, result);
      if (refused) {
        return <WorkspaceRefusal organization={refused.organization} workspace={refused.workspace} page="staff" title="Staff are unavailable" />;
      }
    }
    return <StaffFailure failure={result.failure} />;
  }

  const readOnly = result.organization.status !== "active";
  const canManage = result.organization.role === "owner" && !readOnly;
  const sessionRevision = canManage ? (await cookies()).get(SESSION_REVISION_COOKIE)?.value ?? null : null;
  const next = result.data.hasMore && offset <= MAX_OFFSET - LIMIT
    ? `/dashboard/staff?organization=${encodeURIComponent(result.organizationId)}&offset=${offset + LIMIT}`
    : null;
  const previous = offset > 0
    ? `/dashboard/staff?organization=${encodeURIComponent(result.organizationId)}&offset=${Math.max(0, offset - LIMIT)}`
    : null;

  const { items } = result.data;
  const content = (
    <>
      <PageHeader
        actions={canManage ? <AddStaffButton /> : null}
        description={
          readOnly
            ? "This organization is read-only. Staff access cannot change while it is inactive."
            : "Owner controls for staff access. Deactivating a staff member revokes access to this gym immediately; history is kept."
        }
        headingId="staff-heading"
        title="Staff"
      />

      {items.length === 0 ? (
        <EmptyState
          action={canManage ? <AddStaffButton /> : null}
          description={canManage
            ? "Add the people who work in this gym. Each person gets their own sign-in, role and sites."
            : "Staff accounts will appear here once they exist."}
          title="No staff yet"
        />
      ) : (
        <Card className="gap-0 overflow-hidden rounded-2xl p-0">
          <ul aria-label="Staff members" className="divide-y divide-border">
            {staffRows(items).map(({ staff, name, email }) => (
              <li key={staff.id}>
                <Link
                  className="flex min-h-16 items-center gap-3 px-5 py-4 no-underline transition-colors hover:bg-muted/50 focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none focus-visible:ring-inset"
                  href={staffDetailHref(staff.id, result.organizationId)}
                  prefetch={false}
                >
                  <span className="min-w-0 flex-1">
                    <span className="block font-medium break-words">{name}</span>{" "}
                    {email ? <><span className="mt-1 block text-sm break-all text-muted-foreground">{email}</span>{" "}</> : null}
                    <span className="mt-1 block text-sm break-words text-muted-foreground">
                      {staffRowRoleLabel(staff)} · {staffSiteAccessLabel(staff, result.organization.sites, ROW_SITES)}
                    </span>
                  </span>{" "}
                  <span className="shrink-0 rounded-full border border-border px-3 py-1 text-sm">{staffStateLabel(staff)}</span>
                  <ChevronRight aria-hidden="true" className="size-4 shrink-0 text-muted-foreground" />
                </Link>
              </li>
            ))}
          </ul>
        </Card>
      )}

      {items.length > 0 || offset > 0 ? (
        <Pagination label="Staff pages" previous={previous} next={next}>
          Showing {offset + (items.length ? 1 : 0)}–{offset + items.length}
        </Pagination>
      ) : null}

      {canManage ? (
        <Card className="gap-3 rounded-2xl p-5">
          <section aria-labelledby="cash-pin-heading" className="flex flex-col gap-3">
            <h2 className="text-lg font-semibold" id="cash-pin-heading">Payment PIN</h2>
            <CashPinToggle key={result.organizationId} cashPinRequired={result.organization.cashPinRequired} organizationId={result.organizationId} />
          </section>
        </Card>
      ) : null}
    </>
  );

  return (
    <WorkspaceShell organization={result.organization} workspace={result.workspace} trail={[{ label: "Staff" }]}>
      {canManage ? (
        <AddStaffProvider action={createStaffAction} key={result.organizationId} organizationId={result.organization.id} sessionRevision={sessionRevision} sites={result.organization.sites}>
          {content}
        </AddStaffProvider>
      ) : content}
    </WorkspaceShell>
  );
}
