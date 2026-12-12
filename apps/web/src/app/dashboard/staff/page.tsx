import { Pagination } from "@/components/pagination";
import { workspaceLinkClass } from "@/components/ui/link-styles";
import Link from "next/link";
import { randomUUID } from "node:crypto";
import { Suspense } from "react";

import { EmptyState } from "@/components/empty-state";
import { PageHeader } from "@/components/page-header";
import { Card } from "@/components/ui/card";
import { createCustomerApiRequester, type CustomerApiRequester } from "@/lib/api/customer-api";
import type { MeContextOrganization } from "@/lib/api/me-context";
import { StaffFailure } from "./_components/staff-state";
import { CreateStaffForm } from "./_components/create-staff-form";
import { createStaffAction } from "./actions";
import { CashPinToggle } from "../payments/pin-controls";
import { staffDisplayLabel, staffPageResponseValidator, staffStateLabel, type StaffPage } from "./contracts";
import { selectedOrganization } from "@/app/dashboard/_lib/selected-organization";
import { staffRolePageResponseValidator, type StaffRolePage } from "../roles/contracts";
import { WorkspaceShell } from "../_components/workspace-shell";

export const dynamic = "force-dynamic";
const LIMIT = 25;
const MAX_OFFSET = 100_000;

const INLINE_LINK_CLASS =
  "font-medium text-primary underline decoration-primary/60 underline-offset-2 transition-colors hover:text-success-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none";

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

  const staff = request<StaffPage>({
    path: `/staff?limit=${LIMIT}&offset=${offset}`,
    organizationId: selection.organizationId,
    validateResponse: staffPageResponseValidator(selection.organizationId, LIMIT, offset),
  });
  const roles = loadRoleOptions(request, selection.organizationId);
  const result = await staff;
  if (!result.ok) return <StaffFailure failure={result.failure} />;

  const readOnly = result.organization.status !== "active";
  const isOwner = result.organization.role === "owner";
  const next = result.data.hasMore && offset <= MAX_OFFSET - LIMIT
    ? `/dashboard/staff?organization=${encodeURIComponent(result.organizationId)}&offset=${offset + LIMIT}`
    : null;
  const previous = offset > 0
    ? `/dashboard/staff?organization=${encodeURIComponent(result.organizationId)}&offset=${Math.max(0, offset - LIMIT)}`
    : null;

  return (
    <WorkspaceShell organization={result.organization} trail={[{ label: "Staff" }]}>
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
            <Suspense fallback={<p className="text-sm text-muted-foreground" role="status">Loading custom roles…</p>}>
              <CreateStaffRoleOptions organization={result.organization} options={roles} />
            </Suspense>
          </section>
        </Card>
      ) : null}

      {isOwner && !readOnly ? (
        <Card className="gap-3 rounded-2xl p-5">
          <section aria-labelledby="cash-pin-heading" className="flex flex-col gap-3">
            <h2 className="text-lg font-semibold" id="cash-pin-heading">Payment PIN</h2>
            <p className="text-sm leading-relaxed text-muted-foreground">
              {result.organization.cashPinRequired
                ? "Cash collections and corrections currently require the collector's personal 4-digit PIN. Staff without a configured PIN are asked to set one first."
                : "Cash collections do not require a PIN. Turn the PIN on so every collector must confirm their personal 4-digit code."}
            </p>
            <CashPinToggle cashPinRequired={result.organization.cashPinRequired} organizationId={result.organizationId} />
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
                    {staff.siteIds.length === 0 ? "No site access" : `${staff.siteIds.length} site(s)`}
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


async function loadRoleOptions(request: CustomerApiRequester, organizationId: string) {
  const context = await request.getContext();
  if (!context.ok) return null;
  const organization = context.context.organizations.find(item => item.id.toLowerCase() === organizationId.toLowerCase());
  if (organization?.role !== "owner" || organization.status !== "active") return null;
  return request<StaffRolePage>({
    path: "/staff-roles?limit=100&offset=0",
    organizationId: organization.id,
    validateResponse: staffRolePageResponseValidator(organization.id, 100, 0),
    authorizeOrganization: (selected) => selected.role === "owner",
  });
}

async function CreateStaffRoleOptions({ organization, options }: {
  organization: MeContextOrganization;
  options: ReturnType<typeof loadRoleOptions>;
}) {
  const roles = await options;
  if (!roles?.ok) {
    return <p className="text-sm text-warning-foreground" role="status">Custom roles are unavailable right now; retry loading Staff to create an account.</p>;
  }
  const { cashierPreset } = roles.data.catalog;
  if (roles.data.items.length === 0 && !cashierPreset) {
    return <p className="text-sm text-muted-foreground">Create a custom role first in <Link className={INLINE_LINK_CLASS} href={`/dashboard/roles?organization=${encodeURIComponent(organization.id)}`} prefetch={false}>Roles</Link>.</p>;
  }
  return <CreateStaffForm action={createStaffAction} organizationId={organization.id} sites={organization.sites} catalog={roles.data.catalog} roles={roles.data.items} idempotencyKey={randomUUID()} />;
}
