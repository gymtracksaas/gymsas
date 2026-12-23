import { Pagination } from "@/components/pagination";
import { workspaceLinkClass } from "@/components/ui/link-styles";
import { WorkspaceLink as Link } from "@/components/unsaved-changes";
import { randomUUID } from "node:crypto";
import { cookies } from "next/headers";

import { EmptyState } from "@/components/empty-state";
import { PageHeader } from "@/components/page-header";
import { Card } from "@/components/ui/card";
import { createCustomerApiRequester } from "@/lib/api/customer-api";
import { SESSION_REVISION_COOKIE } from "@/lib/auth/session-revision";
import { StaffFailure } from "./_components/staff-state";
import { WorkspaceRefusal, resolveRefusedWorkspace } from "../_components/workspace-refusal";
import { CreateStaffForm } from "./_components/create-staff-form";
import { createStaffAction } from "./actions";
import { CashPinToggle } from "../payments/pin-controls";
import { staffDisplayLabel, staffPageResponseValidator, staffSiteAccessLabel, staffStateLabel, type StaffPage } from "./contracts";
import { selectedOrganization } from "@/app/dashboard/_lib/selected-organization";
import { WorkspaceShell } from "../_components/workspace-shell";

export const dynamic = "force-dynamic";
const LIMIT = 25;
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
    path: `/staff?limit=${LIMIT}&offset=${offset}`,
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
  const isOwner = result.organization.role === "owner";
  const sessionRevision = isOwner && !readOnly ? (await cookies()).get(SESSION_REVISION_COOKIE)?.value ?? null : null;
  const next = result.data.hasMore && offset <= MAX_OFFSET - LIMIT
    ? `/dashboard/staff?organization=${encodeURIComponent(result.organizationId)}&offset=${offset + LIMIT}`
    : null;
  const previous = offset > 0
    ? `/dashboard/staff?organization=${encodeURIComponent(result.organizationId)}&offset=${Math.max(0, offset - LIMIT)}`
    : null;

  return (
    <WorkspaceShell organization={result.organization} workspace={result.workspace} trail={[{ label: "Staff" }]}>
      <PageHeader
        description={
          readOnly
            ? "This organization is read-only. Staff access cannot change while it is inactive."
            : "Owner controls for staff access. Deactivating a staff member revokes access to this gym immediately; history is kept."
        }
        headingId="staff-heading"
        title="Staff"
      />

      {isOwner && !readOnly ? (
        <Card className="gap-3 rounded-2xl p-5">
          <section aria-labelledby="create-staff-title" className="flex flex-col gap-3">
            <h2 className="text-lg font-semibold" id="create-staff-title">Create staff account</h2>
            <p className="text-sm leading-relaxed text-muted-foreground">Choose Caissier or an existing custom role. A staff member must change their temporary password within 72 hours. Owners cannot resend credentials themselves.</p>
            <CreateStaffForm action={createStaffAction} idempotencyKey={randomUUID()} key={result.organizationId} organizationId={result.organization.id} sessionRevision={sessionRevision} sites={result.organization.sites} />
          </section>
        </Card>
      ) : null}

      {isOwner && !readOnly ? (
        <Card className="gap-3 rounded-2xl p-5">
          <section aria-labelledby="cash-pin-heading" className="flex flex-col gap-3">
            <h2 className="text-lg font-semibold" id="cash-pin-heading">Payment PIN</h2>
            <CashPinToggle key={result.organizationId} cashPinRequired={result.organization.cashPinRequired} organizationId={result.organizationId} />
          </section>
        </Card>
      ) : null}

      {result.data.items.length === 0 ? (
        <EmptyState
          description="Staff accounts will appear here once they exist."
          title="No staff yet"
        />
      ) : (
        <Card className="gap-0 overflow-hidden rounded-2xl p-0">
          <ul className="divide-y divide-border">
            {result.data.items.map((staff) => (
              <li className="flex flex-wrap items-center justify-between gap-3 px-5 py-4" key={staff.id}>
                <div className="min-w-0">
                  <p className="font-medium break-words">
                    {staffDisplayLabel(staff)}
                  </p>
                  <p className="mt-1 text-sm break-words text-muted-foreground">
                    {staff.contactEmail ?? "Email unavailable"} · {staffStateLabel(staff)} ·{" "}
                    {staffSiteAccessLabel(staff)}
                  </p>
                </div>
                <Link
                  className={workspaceLinkClass}
                  href={`/dashboard/staff/${encodeURIComponent(staff.id)}?organization=${encodeURIComponent(result.organizationId)}`}
                  prefetch={false}
                >
                  View staff
                </Link>
              </li>
            ))}
          </ul>
        </Card>
      )}

      <Pagination label="Staff pages" previous={previous} next={next}>
      Showing {offset + (result.data.items.length ? 1 : 0)}–{offset + result.data.items.length}
    </Pagination>
    </WorkspaceShell>
  );
}

