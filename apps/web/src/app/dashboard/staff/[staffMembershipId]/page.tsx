import Link from "next/link";

import { requestCustomerApi } from "@/lib/api/customer-api";
import { StaffFailure, StaffShell } from "../_components/staff-state";
import { DeactivateStaffForm } from "../_components/deactivate-staff";
import { AssignStaffForm } from "../_components/assign-staff";
import { deactivateStaffAction } from "../actions";
import { canDeactivateStaff, staffAccountRoleLabel, staffMemberResponseValidator, staffRoleDetailLabel, staffStateLabel, validUuid, type StaffMember } from "../contracts";
import { staffRolePageResponseValidator, type StaffRolePage } from "../../roles/contracts";
import { selectedStaffOrganization } from "../workspace";

export const dynamic = "force-dynamic";

export default async function StaffDetailPage({ params, searchParams }: {
  params: Promise<{ staffMembershipId: string }>;
  searchParams: Promise<{ organization?: string | string[] }>;
}) {
  const [{ staffMembershipId }, query] = await Promise.all([params, searchParams]);
  const selection = await selectedStaffOrganization(query.organization, `/dashboard/staff/${encodeURIComponent(staffMembershipId)}`);
  if ("failure" in selection) return <StaffFailure failure={selection.failure} />;
  if (typeof selection.organizationId !== "string") return <StaffFailure failure="validation" />;
  if (!validUuid(staffMembershipId)) return <StaffFailure failure="not-found" />;

  const result = await requestCustomerApi<StaffMember>({
    path: `/staff/${staffMembershipId.toLowerCase()}`,
    organizationId: selection.organizationId,
    validateResponse: staffMemberResponseValidator(selection.organizationId, staffMembershipId),
  });
  if (!result.ok) return <StaffFailure failure={result.failure} />;

  const staff = result.data;
  const organization = result.organization;
  const canReassign = organization.role === "owner" && organization.status === "active" &&
    staff.status === "active" && staff.role === null;
  const rolesResult = canReassign ? await requestCustomerApi<StaffRolePage>({
    path: "/staff-roles?limit=100&offset=0",
    organizationId: result.organizationId,
    validateResponse: staffRolePageResponseValidator(result.organizationId, 100, 0),
    authorizeOrganization: (viewed) => viewed.role === "owner",
  }) : null;
  const activeSites = staff.siteIds
    .map((siteId) => organization.sites.find((site) => site.id.toLowerCase() === siteId.toLowerCase())?.name)
    .filter((name): name is string => typeof name === "string");
  const deactivated = staff.status === "deactivated";

  return (
    <StaffShell organizationId={result.organizationId} title={staffAccountRoleLabel(staff)}>
      <div className="max-w-3xl rounded-2xl border border-slate-800 bg-slate-900 p-5 sm:p-7">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <p className="text-sm text-slate-300">Staff details</p>
          <span className="rounded-full border border-slate-700 px-3 py-1 text-sm">{staffStateLabel(staff)}</span>
        </div>
        <dl className="mt-5 grid gap-4 sm:grid-cols-2">
          <Detail label="Name" value={staff.displayName ?? "Name unavailable"} />
          <Detail label="Email" value={staff.contactEmail ?? "Email unavailable"} />
          <Detail label="Role" value={staffRoleDetailLabel(staff)} />
          <Detail label="Access" value={deactivated ? "Revoked" : "Active"} />
          <Detail label="Auth account" value={staff.authUserId} />
          <Detail label="Staff membership" value={staff.id} />
          <Detail label="Site access" value={activeSites.length ? activeSites.join(", ") : "No site access"} />
          <Detail label="Deactivated at" value={staff.revokedAt ?? "Not deactivated"} />
        </dl>

        {deactivated ? (
          <p
            className="mt-6 rounded-lg border border-amber-800 bg-amber-950/40 p-4 text-sm text-amber-100"
            role="status"
          >
            This staff account is deactivated. Its access to this gym is revoked
            immediately, including with an access token that is still valid. Its
            sign-in and any other gym membership are unchanged. Reactivation is
            not available in this release.
          </p>
        ) : null}
        {!deactivated && organization.status !== "active" ? (
          <p className="mt-6 rounded-lg border border-amber-800 bg-amber-950/40 p-4 text-sm text-amber-100" role="status">
            This organization is inactive, so staff access cannot change right now.
          </p>
        ) : null}

        <div className="mt-7 flex flex-wrap gap-3">
          <Link className="rounded-lg border border-slate-700 px-4 py-2.5" href={`/dashboard/staff?organization=${encodeURIComponent(result.organizationId)}`}>
            Back to Staff
          </Link>
        </div>

        {canReassign ? (
          <section aria-labelledby="assign-staff-title" className="mt-8 border-t border-slate-800 pt-6">
            <h2 className="text-lg font-semibold" id="assign-staff-title">Change role and site access</h2>
            <p className="mt-2 text-sm text-slate-300">
              Preview the exact role and site change, then confirm it. Access is
              re-evaluated from the live assignment on the next request, including
              with an access token that is still valid. The password is unchanged.
            </p>
            <div className="mt-4">
              {rolesResult && !rolesResult.ok ? (
                <p className="text-sm text-amber-200" role="status">Custom roles are unavailable right now; reload to edit this assignment.</p>
              ) : rolesResult?.ok ? (
                <AssignStaffForm
                  currentRoleId={staff.customRoleId}
                  currentSiteIds={staff.siteIds}
                  organizationId={result.organizationId}
                  roles={rolesResult.data.items}
                  sites={organization.sites}
                  staffMembershipId={staff.id}
                />
              ) : null}
            </div>
          </section>
        ) : null}

        {canDeactivateStaff(organization, staff) ? (
          <section aria-labelledby="deactivate-staff-title" className="mt-8 border-t border-slate-800 pt-6">
            <h2 className="text-lg font-semibold" id="deactivate-staff-title">Deactivate staff access</h2>
            <p className="mt-2 text-sm text-slate-300">
              The staff member loses access to this gym immediately, including
              with an access token that is still valid. Their sign-in and any
              other gym membership are unchanged, and their history is retained.
            </p>
            <div className="mt-4">
              <DeactivateStaffForm
                action={deactivateStaffAction}
                organizationId={result.organizationId}
                staffMembershipId={staff.id}
              />
            </div>
          </section>
        ) : null}
      </div>
    </StaffShell>
  );
}

function Detail({ label, value }: { label: string; value: string }) {
  return <div><dt className="text-xs font-semibold uppercase tracking-wide text-slate-400">{label}</dt><dd className="mt-1 break-words text-sm text-slate-100">{value}</dd></div>;
}
