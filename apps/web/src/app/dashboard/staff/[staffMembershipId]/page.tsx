import Link from "next/link";

import { Card } from "@/components/ui/card";
import { createCustomerApiRequester } from "@/lib/api/customer-api";
import { WorkspaceShell } from "../../_components/workspace-shell";
import { StaffFailure } from "../_components/staff-state";
import { DeactivateStaffForm } from "../_components/deactivate-staff";
import { AssignStaffForm } from "../_components/assign-staff";
import { ResetCashPinButton } from "../../payments/pin-controls";
import { deactivateStaffAction } from "../actions";
import { canDeactivateStaff, staffAccountRoleLabel, staffDisplayLabel, staffListHref, staffMemberResponseValidator, staffRoleDetailLabel, staffStateLabel, validUuid, type StaffMember } from "../contracts";
import { staffRolePageResponseValidator, type StaffRolePage } from "../../roles/contracts";
import { selectedOrganization } from "@/app/dashboard/_lib/selected-organization";

export const dynamic = "force-dynamic";

export default async function StaffDetailPage({ params, searchParams }: {
  params: Promise<{ staffMembershipId: string }>;
  searchParams: Promise<{ organization?: string | string[] }>;
}) {
  const [{ staffMembershipId }, query] = await Promise.all([params, searchParams]);
  const selection = await selectedOrganization(query.organization, `/dashboard/staff/${encodeURIComponent(staffMembershipId)}`);
  if ("failure" in selection) return <StaffFailure failure={selection.failure} />;
  if (typeof selection.organizationId !== "string") return <StaffFailure failure="validation" />;
  if (!validUuid(staffMembershipId)) return <StaffFailure failure="not-found" />;

  const request = createCustomerApiRequester();
  const result = await request<StaffMember>({
    path: `/staff/${staffMembershipId.toLowerCase()}`,
    organizationId: selection.organizationId,
    validateResponse: staffMemberResponseValidator(selection.organizationId, staffMembershipId),
  });
  if (!result.ok) return <StaffFailure failure={result.failure} />;

  const staff = result.data;
  const organization = result.organization;
  const canReassign = organization.role === "owner" && organization.status === "active" &&
    staff.status === "active" && staff.role === null;
  const rolesResult = canReassign ? await request<StaffRolePage>({
    path: "/staff-roles?limit=100&offset=0",
    organizationId: result.organizationId,
    validateResponse: staffRolePageResponseValidator(result.organizationId, 100, 0),
    authorizeOrganization: (viewed) => viewed.role === "owner",
  }) : null;
  const activeSites = staff.siteIds
    .map((siteId) => organization.sites.find((site) => site.id.toLowerCase() === siteId.toLowerCase())?.name)
    .filter((name): name is string => typeof name === "string");
  const deactivated = staff.status === "deactivated";
  const siteAccess = staff.role === "owner" && !deactivated
    ? "All sites · Owner"
    : activeSites.join(", ") || "No site access";
  const listHref = staffListHref(result.organizationId);

  return (
    <WorkspaceShell
      organization={organization}
      workspace={result.workspace}
      trail={[{ label: "Staff", href: listHref }, { label: "Staff member" }]}
    >
      <section aria-labelledby="staff-detail-heading" className="flex flex-col gap-3">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div className="flex min-w-0 flex-col gap-2">
            <h1
              className="text-3xl font-semibold tracking-tight break-words sm:text-4xl"
              id="staff-detail-heading"
            >
              {staffDisplayLabel(staff)}
            </h1>
            <p className="max-w-3xl text-[15px] leading-relaxed text-muted-foreground">
              {staffAccountRoleLabel(staff)}
            </p>
          </div>
          <span className="rounded-full border border-border px-3 py-1 text-sm">
            {staffStateLabel(staff)}
          </span>
        </div>
      </section>

      <Card className="max-w-3xl gap-5 rounded-2xl p-5 sm:p-7">
        <h2 className="text-lg font-semibold">Staff details</h2>
        <dl className="grid gap-4 sm:grid-cols-2">
          <Detail label="Name" value={staff.displayName ?? "Name unavailable"} />
          <Detail label="Email" value={staff.contactEmail ?? "Email unavailable"} />
          <Detail label="Role" value={staffRoleDetailLabel(staff)} />
          <Detail label="Access" value={deactivated ? "Revoked" : "Active"} />
          <Detail label="Auth account" value={staff.authUserId} />
          <Detail label="Staff membership" value={staff.id} />
          <Detail label="Site access" value={siteAccess} />
          <Detail label="Deactivated at" value={staff.revokedAt ?? "Not deactivated"} />
        </dl>

        {deactivated ? (
          <p
            className="rounded-lg border border-warning-border bg-warning/40 p-4 text-sm text-warning-foreground"
            role="status"
          >
            This staff account is deactivated. Its access to this gym is revoked
            immediately, including with an access token that is still valid. Its
            sign-in and any other gym membership are unchanged. Reactivation is
            not available in this release.
          </p>
        ) : null}
        {!deactivated && organization.status !== "active" ? (
          <p className="rounded-lg border border-warning-border bg-warning/40 p-4 text-sm text-warning-foreground" role="status">
            This organization is inactive, so staff access cannot change right now.
          </p>
        ) : null}

        <div className="flex flex-wrap gap-3">
          <Link className="inline-flex min-h-11 items-center rounded-lg border border-border px-4 no-underline font-medium transition-colors hover:bg-muted/50 focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background focus-visible:outline-none" href={listHref} prefetch={false}>
            Back to Staff
          </Link>
        </div>
      </Card>

      {canReassign ? (
        <section aria-labelledby="assign-staff-title">
          <Card className="max-w-3xl gap-4 rounded-2xl p-5 sm:p-7">
            <h2 className="text-lg font-semibold" id="assign-staff-title">Change role and site access</h2>
            <p className="text-sm leading-relaxed text-muted-foreground">
              Preview the exact role and site change, then confirm it. Access is
              re-evaluated from the live assignment on the next request, including
              with an access token that is still valid. The password is unchanged.
            </p>
            <div>
              {rolesResult && !rolesResult.ok ? (
                <p className="text-sm text-warning-foreground" role="status">Custom roles are unavailable right now; reload to edit this assignment.</p>
              ) : rolesResult?.ok ? (
                <AssignStaffForm
                  currentRoleId={staff.customRoleId}
                  currentSiteIds={staff.siteIds}
                  organizationId={result.organizationId}
                  roles={rolesResult.data.items}
                  permissions={rolesResult.data.catalog.items}
                  sites={organization.sites}
                  staffMembershipId={staff.id}
                  staffName={staffDisplayLabel(staff)}
                />
              ) : null}
            </div>
          </Card>
        </section>
      ) : null}

      {canDeactivateStaff(organization, staff) ? (
        <section aria-labelledby="deactivate-staff-title">
          <Card className="max-w-3xl gap-4 rounded-2xl p-5 sm:p-7">
            <h2 className="text-lg font-semibold" id="deactivate-staff-title">Deactivate staff access</h2>
            <p className="text-sm leading-relaxed text-muted-foreground">
              The staff member loses access to this gym immediately, including
              with an access token that is still valid. Their sign-in and any
              other gym membership are unchanged, and their history is retained.
            </p>
            <div>
              <DeactivateStaffForm
                action={deactivateStaffAction}
                organizationId={result.organizationId}
                staffMembershipId={staff.id}
              />
            </div>
          </Card>
        </section>
      ) : null}

      {canDeactivateStaff(organization, staff) ? (
        <section aria-labelledby="reset-cash-pin-title">
          <Card className="max-w-3xl gap-4 rounded-2xl p-5 sm:p-7">
            <h2 className="text-lg font-semibold" id="reset-cash-pin-title">Reset cash PIN</h2>
            <p className="text-sm leading-relaxed text-muted-foreground">
              Removes this staff member&apos;s personal 4-digit cash code in this
              gym. The next collection attempt by them is refused until they
              configure a new code with their own password. Their sign-in,
              role and site access are unchanged.
            </p>
            <ResetCashPinButton organizationId={result.organizationId} staffMembershipId={staff.id} />
          </Card>
        </section>
      ) : null}
    </WorkspaceShell>
  );
}

function Detail({ label, value }: { label: string; value: string }) {
  return (
    <div>
      <dt className="text-[11px] font-semibold tracking-[0.1em] text-muted-foreground uppercase">{label}</dt>
      <dd className="mt-1 break-words text-sm leading-relaxed text-foreground">{value}</dd>
    </div>
  );
}
