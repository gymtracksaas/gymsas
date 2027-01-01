
import { PageHeader } from "@/components/page-header";
import { StatusPill } from "@/components/status";
import { Card } from "@/components/ui/card";
import { Detail, DetailList } from "../../_components/record-ui";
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
    >
      <PageHeader
        back={{ href: listHref, label: "Retour à l’équipe" }}
        description={staffAccountRoleLabel(staff)}
        headingId="staff-detail-heading"
        status={<StatusPill label={staffStateLabel(staff)} tone={deactivated ? "neutral" : "positive"} />}
        title={staffDisplayLabel(staff)}
      />

      <div className="grid items-start gap-5 xl:grid-cols-2">
      <Card className="gap-5 rounded-2xl p-5 sm:p-6">
        <h2 className="text-base font-semibold">Informations de la personne</h2>
        <ProfilePhoto id={staff.id} kind="staff" label={staffDisplayLabel(staff)} organizationId={result.organizationId} photoVersion={staff.photoVersion ?? null} />
        <DetailList>
          <Detail label="Nom">{staff.displayName ?? "Nom indisponible"}</Detail>
          <Detail label="E-mail">{staff.contactEmail ?? "E-mail indisponible"}</Detail>
          <Detail label="Rôle">{staffRoleDetailLabel(staff)}</Detail>
          <Detail label="Accès">{deactivated ? "Révoqué" : "Actif"}</Detail>
          <Detail label="Accès aux sites">{siteAccess}</Detail>
          {staff.revokedAt ? (
            <Detail label="Désactivé le">{formatSiteDateTime(staff.revokedAt, organization.sites[0]?.timezone ?? MOROCCO_TIME_ZONE)}</Detail>
          ) : null}
        </DetailList>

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
      </Card>

      {staff.hasOpenCash&&organization.role==="owner"?<p role="status" className="rounded-lg border border-warning-border p-4 text-sm">Cette personne a encore une caisse ouverte. Vous pouvez retirer son accès immédiatement ; la caisse et ses encaissements resteront à son nom. Clôturez-la depuis Ma caisse.</p>:null}
      {canReassign ? (
        <section aria-labelledby="assign-staff-title">
          <Card className="gap-4 rounded-2xl p-5 sm:p-6">
            <h2 className="text-base font-semibold" id="assign-staff-title">Modifier le rôle et les sites</h2>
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
          <Card className="gap-4 rounded-2xl p-5 sm:p-6">
            <h2 className="text-base font-semibold" id="reset-cash-pin-title">Réinitialiser le code de caisse</h2>
            <p className="text-sm leading-relaxed text-muted-foreground">
              Supprime le code de caisse personnel à 4 chiffres de cette personne dans cette salle. Son prochain encaissement est refusé tant qu’elle n’a pas créé un nouveau code avec son mot de passe. Sa connexion, son rôle et ses sites ne changent pas.
            </p>
            <ResetCashPinButton organizationId={result.organizationId} staffMembershipId={staff.id} />
          </Card>
        </section>
      ) : null}
      </div>
    </WorkspaceShell>
  );
}
