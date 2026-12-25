import Link from "next/link";

import { Card } from "@/components/ui/card";
import { ProfilePhoto } from "../../_components/profile-photo";
import { createCustomerApiRequester } from "@/lib/api/customer-api";
import { formatSiteDateTime, MOROCCO_TIME_ZONE } from "@/lib/format";
import { WorkspaceShell } from "../../_components/workspace-shell";
import { WorkspaceRefusal, resolveRefusedWorkspace } from "../../_components/workspace-refusal";
import { StaffFailure } from "../_components/staff-state";
import { DeactivateStaffSection } from "../_components/deactivate-staff";
import { AssignStaffForm } from "../_components/assign-staff";
import { ResetCashPinButton } from "../../payments/pin-controls";
import { deactivateStaffAction } from "../actions";
import { canDeactivateStaff, staffAccountRoleLabel, staffDisplayLabel, staffListHref, staffMemberResponseValidator, staffRoleDetailLabel, staffSiteAccessLabel, staffStateLabel, validUuid, type StaffMember } from "../contracts";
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
  if (!result.ok) {
    if (result.failure === "forbidden") {
      const refused = await resolveRefusedWorkspace(selection.organizationId, request, result);
      if (refused) {
        return <WorkspaceRefusal organization={refused.organization} workspace={refused.workspace} page="staff" title="Équipe indisponible" />;
      }
    }
    return <StaffFailure failure={result.failure} />;
  }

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
  const deactivated = staff.status === "deactivated";
  const siteAccess = staffSiteAccessLabel(staff, organization.sites);
  const listHref = staffListHref(result.organizationId);

  return (
    <WorkspaceShell
      organization={organization}
      workspace={result.workspace}
      trail={[{ label: "Équipe", href: listHref }, { label: "Personne" }]}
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
        <h2 className="text-lg font-semibold">Informations de la personne</h2>
        <ProfilePhoto id={staff.id} kind="staff" label={staffDisplayLabel(staff)} organizationId={result.organizationId} photoVersion={staff.photoVersion ?? null} />
        <dl className="grid gap-4 sm:grid-cols-2">
          <Detail label="Nom" value={staff.displayName ?? "Nom indisponible"} />
          <Detail label="E-mail" value={staff.contactEmail ?? "E-mail indisponible"} />
          <Detail label="Rôle" value={staffRoleDetailLabel(staff)} />
          <Detail label="Accès" value={deactivated ? "Révoqué" : "Actif"} />
          <Detail label="Accès aux sites" value={siteAccess} />
          {staff.revokedAt ? (
            <Detail
              label="Désactivé le"
              value={formatSiteDateTime(staff.revokedAt, organization.sites[0]?.timezone ?? MOROCCO_TIME_ZONE)}
            />
          ) : null}
        </dl>

        {deactivated ? (
          <p
            className="rounded-lg border border-warning-border bg-warning/40 p-4 text-sm text-warning-foreground"
            role="status"
          >
            Cette personne est désactivée. Son accès à cette salle a pris fin immédiatement. Son compte, son accès à d’autres salles et son historique sont conservés. Vous ne pouvez pas réactiver cette personne.
          </p>
        ) : null}
        {!deactivated && organization.status !== "active" ? (
          <p className="rounded-lg border border-warning-border bg-warning/40 p-4 text-sm text-warning-foreground" role="status">
            Cette salle n’est pas active : les accès de l’équipe ne peuvent pas changer pour le moment.
          </p>
        ) : null}

        <div className="flex flex-wrap gap-3">
          <Link className="inline-flex min-h-11 items-center rounded-lg border border-border px-4 no-underline font-medium transition-colors hover:bg-muted/50 focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background focus-visible:outline-none" href={listHref} prefetch={false}>
            Retour à l’équipe
          </Link>
        </div>
      </Card>

      {canReassign ? (
        <section aria-labelledby="assign-staff-title">
          <Card className="max-w-3xl gap-4 rounded-2xl p-5 sm:p-7">
            <h2 className="text-lg font-semibold" id="assign-staff-title">Modifier le rôle et les sites</h2>
            <p className="text-sm leading-relaxed text-muted-foreground">
              Vérifiez la modification exacte du rôle et des sites, puis confirmez-la. Le nouvel accès s’applique immédiatement. Le mot de passe ne change pas.
            </p>
            <div>
              {rolesResult && !rolesResult.ok ? (
                <p className="text-sm text-warning-foreground" role="status">Les rôles personnalisés sont indisponibles pour le moment. Rechargez la page pour modifier cet accès.</p>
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

      {organization.role === "owner" && organization.status === "active" && staff.role !== "owner" ? (
        <DeactivateStaffSection
          action={deactivateStaffAction}
          canDeactivate={canDeactivateStaff(organization, staff)}
          organizationId={result.organizationId}
          staffMembershipId={staff.id}
        />
      ) : null}

      {canDeactivateStaff(organization, staff) ? (
        <section aria-labelledby="reset-cash-pin-title">
          <Card className="max-w-3xl gap-4 rounded-2xl p-5 sm:p-7">
            <h2 className="text-lg font-semibold" id="reset-cash-pin-title">Réinitialiser le code de caisse</h2>
            <p className="text-sm leading-relaxed text-muted-foreground">
              Supprime le code de caisse personnel à 4 chiffres de cette personne dans cette salle. Son prochain encaissement est refusé tant qu’elle n’a pas créé un nouveau code avec son mot de passe. Sa connexion, son rôle et ses sites ne changent pas.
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
