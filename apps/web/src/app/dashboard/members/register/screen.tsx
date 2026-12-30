import { createHash } from "node:crypto";
import { cookies } from "next/headers";
import type { MeContextOrganization, SelectedWorkspace } from "@/lib/api/me-context";
import Link from "next/link";
import { redirect } from "next/navigation";

import { ActionLink, actionClass } from "@/components/actions";
import { EmptyState } from "@/components/empty-state";
import { Card } from "@/components/ui/card";
import { createCustomerApiRequester } from "@/lib/api/customer-api";
import { SESSION_REVISION_COOKIE } from "@/lib/auth/session-revision";
import { validatePlanPage } from "../../memberships/contracts";
import { canCollectCash, canRegisterWithoutCollect } from "../../deadlines/contracts";
import { checkoutCapabilities } from "../../deadlines/checkout-capabilities";
import { CheckoutWorkspace } from "../../deadlines/checkout-workspace";
import { RegisterCollectWorkspace } from "../_components/register-collect-workspace";
import { registrationPlanOption } from "../register-options";
import { PendingRegistrationReceipt } from "../_components/pending-registration-receipt";
import { MemberFailure } from "../_components/member-state";
import { MembersWorkspace } from "../_components/members-workspace";
import { selectedOrganization } from "@/app/dashboard/_lib/selected-organization";
import { prefillFromParams, type MemberPrefillParams } from "@/app/dashboard/_lib/member-prefill";
import { dashboardReturnHref } from "@/app/dashboard/_lib/page-access";

import { FormDialogBody } from "../../_components/dashboard-form-dialog";

const PLAN_LIMIT = 100;
const PATH = "/dashboard/members/register";

export async function RegisterCollectScreen({ searchParams, inDialog }: { inDialog?: boolean; searchParams: Promise<MemberPrefillParams & { organization?: string | string[] }> }) {
  const Workspace = inDialog ? FormDialogBody : MembersWorkspace;
  const params = await searchParams;
  const requester = createCustomerApiRequester();
  const selection = await selectedOrganization(params.organization, PATH, requester);
  if ("failure" in selection) return <MemberFailure failure={selection.failure} inDialog={inDialog} />;
  if (typeof selection.organizationId !== "string") return <MemberFailure failure="validation" inDialog={inDialog} />;
  const organizationId = selection.organizationId;

  const plansFetchedAt = Date.now();
  const plansResult = await requester({
    path: `/membership-plans?limit=${PLAN_LIMIT}&offset=0&isActive=true&include=offers`,
    organizationId,
    validateResponse: (value) => validatePlanPage(value, { limit: PLAN_LIMIT, offset: 0 }),
  });
  let organization: MeContextOrganization;
  let workspace: SelectedWorkspace | undefined;
  if (plansResult.ok) {
    organization = plansResult.organization;
    workspace = plansResult.workspace;
  }
  else if (plansResult.failure === "unauthenticated") redirect("/login");
  else if (plansResult.failure !== "forbidden") return <MemberFailure failure={plansResult.failure} inDialog={inDialog} />;
  else {
    const result = await requester.getContext();
    if (!result.ok) {
      if (result.reason === "unauthenticated") redirect("/login");
      if (result.reason === "forbidden") redirect("/no-access");
      return <MemberFailure failure="unavailable" inDialog={inDialog} />;
    }
    const contextOrganization = result.context.organizations.find((item) => item.id.toLowerCase() === organizationId.toLowerCase());
    if (!contextOrganization) return <MemberFailure failure="forbidden" inDialog={inDialog} />;
    organization = contextOrganization;
    workspace = {
      user: result.context.user,
      organization: contextOrganization,
      organizationCount: result.context.organizations.length,
      platformAdmin: result.context.platformAdmin,
    };
  }

  const listHref = `/dashboard/members?organization=${encodeURIComponent(organization.id)}`;

  if (!canRegisterWithoutCollect(organization)) {
    const reason = organization.status !== "active"
      ? "Cette salle est en lecture seule tant qu’elle n’est pas active."
      : organization.role === "custom"
        ? "Ce rôle ne permet pas d’inscrire un membre avec un abonnement. Demandez au propriétaire de la salle de vérifier les droits de votre rôle."
        : "Aucun site actif autorisé n’est disponible pour l’inscription. Demandez au propriétaire de la salle de vérifier votre accès aux sites.";
    return (
      <Workspace organization={organization} workspace={workspace}>
        <section aria-labelledby="register-state-heading" className="flex flex-col gap-3">
          <h1 className="text-2xl font-semibold tracking-tight break-words sm:text-3xl" id="register-state-heading">
            Inscription indisponible
          </h1>
          <p className="max-w-3xl text-sm leading-relaxed text-muted-foreground">{reason}</p>
        </section>
        <Card className="gap-4 rounded-2xl p-5">
          <div className="flex flex-wrap gap-3">
            <ActionLink emphasis="secondary" href={listHref}>Retour aux membres</ActionLink>
            <ActionLink emphasis="secondary" href={dashboardReturnHref(organization.id)}>Retour au tableau de bord</ActionLink>
          </div>
        </Card>
      </Workspace>
    );
  }

  if (!plansResult.ok) return <MemberFailure failure={plansResult.failure} inDialog={inDialog} />;
  if (plansResult.data.items.some((item) => item.organizationId.toLowerCase() !== organizationId.toLowerCase() || !item.isActive)) {
    return <MemberFailure failure="contract-error" inDialog={inDialog} />;
  }

  const attemptScope = createHash("sha256")
    .update(JSON.stringify([plansResult.identityId, organization.id]))
    .digest("hex");
  const recovery = <PendingRegistrationReceipt key={attemptScope} attemptScope={attemptScope} organizationId={organization.id} sites={organization.sites} />;

  if (plansResult.data.items.length === 0) {
    const isOwner = organization.role === "owner";
    return (
      <Workspace organization={organization} workspace={workspace}>
        <h1 className="text-2xl font-semibold tracking-tight break-words sm:text-3xl">
          Nouveau membre et encaissement
        </h1>
        {recovery}
        <EmptyState
          title="Aucune formule active"
          description={isOwner
            ? "Ajoutez ou réactivez une formule avant d’inscrire un membre avec encaissement."
            : "Demandez au propriétaire d’ajouter ou de réactiver une formule avant d’inscrire un membre avec encaissement."}
          action={(
            <>
              {isOwner ? (
                <Link
                  className={actionClass("primary")}
                  href={`/dashboard/plans?organization=${encodeURIComponent(organization.id)}`}
                  prefetch={false}
                >
                  Ouvrir les formules
                </Link>
              ) : null}
              <ActionLink emphasis="secondary" href={listHref}>Retour aux membres</ActionLink>
            </>
          )}
        />
      </Workspace>
    );
  }

  return (
    <Workspace organization={organization} workspace={workspace} back={{ href: listHref, label: "Retour aux membres" }}>
      <CheckoutWorkspace capabilities={checkoutCapabilities(organization)}>
        <Card className="max-w-2xl gap-4 rounded-2xl p-5 sm:p-7">
          <RegisterCollectWorkspace
            key={attemptScope}
            attemptScope={attemptScope}
            cashPinRequired={organization.cashPinRequired}
            isOwner={organization.role === "owner"}
            hasCashPin={organization.hasCashPin}
            canCollect={canCollectCash(organization)}
            listHref={listHref}
            organizationId={organization.id}
            plans={plansResult.data.items.map(registrationPlanOption)}
            plansFetchedAt={plansFetchedAt}
            prefill={prefillFromParams(params)}
            sessionRevision={(await cookies()).get(SESSION_REVISION_COOKIE)?.value ?? null}
            sites={organization.sites.map(({ id, name, timezone }) => ({ id, name, timezone }))}
          />
        </Card>
      </CheckoutWorkspace>
    </Workspace>
  );
}
