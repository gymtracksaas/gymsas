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
import { canCollectCash, canRegisterAndCollect } from "../../deadlines/contracts";
import { checkoutCapabilities } from "../../deadlines/checkout-capabilities";
import { CheckoutWorkspace } from "../../deadlines/checkout-workspace";
import { RegisterCollectWorkspace } from "../_components/register-collect-workspace";
import { PendingRegistrationReceipt } from "../_components/pending-registration-receipt";
import { MemberFailure } from "../_components/member-state";
import { MembersWorkspace } from "../_components/members-workspace";
import { REGISTER_COLLECT_LABEL } from "../register-contract";
import { selectedOrganization } from "@/app/dashboard/_lib/selected-organization";
import { dashboardReturnHref } from "@/app/dashboard/_lib/page-access";

export const dynamic = "force-dynamic";

const PLAN_LIMIT = 100;
const PATH = "/dashboard/members/register";

export default async function RegisterCollectPage({ searchParams }: { searchParams: Promise<{ organization?: string | string[] }> }) {
  const params = await searchParams;
  const requester = createCustomerApiRequester();
  const selection = await selectedOrganization(params.organization, PATH, requester);
  if ("failure" in selection) return <MemberFailure failure={selection.failure} />;
  if (typeof selection.organizationId !== "string") return <MemberFailure failure="validation" />;
  const organizationId = selection.organizationId;

  const plansFetchedAt = Date.now();
  const plansResult = await requester({
    path: `/membership-plans?limit=${PLAN_LIMIT}&offset=0&isActive=true`,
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
  else if (plansResult.failure !== "forbidden") return <MemberFailure failure={plansResult.failure} />;
  else {
    const result = await requester.getContext();
    if (!result.ok) {
      if (result.reason === "unauthenticated") redirect("/login");
      if (result.reason === "forbidden") redirect("/no-access");
      return <MemberFailure failure="unavailable" />;
    }
    const contextOrganization = result.context.organizations.find((item) => item.id.toLowerCase() === organizationId.toLowerCase());
    if (!contextOrganization) return <MemberFailure failure="forbidden" />;
    organization = contextOrganization;
    workspace = {
      user: result.context.user,
      organization: contextOrganization,
      organizationCount: result.context.organizations.length,
      platformAdmin: result.context.platformAdmin,
    };
  }

  const listHref = `/dashboard/members?organization=${encodeURIComponent(organization.id)}`;
  const trail = [{ label: "Membres", href: listHref }, { label: REGISTER_COLLECT_LABEL }];

  if (!canRegisterAndCollect(organization)) {
    const reason = organization.status !== "active"
      ? "Cette salle est en lecture seule tant qu’elle n’est pas active."
      : !canCollectCash(organization)
        ? "Votre rôle ne permet pas d’encaisser. Demandez au propriétaire de la salle de vérifier les droits de votre rôle."
        : organization.role === "custom"
          ? "Ce rôle ne permet pas d’inscrire un membre avec encaissement. Demandez au propriétaire de la salle de vérifier les droits de votre rôle."
          : "Aucun site actif autorisé n’est disponible pour l’inscription. Demandez au propriétaire de la salle de vérifier votre accès aux sites.";
    return (
      <MembersWorkspace organization={organization} workspace={workspace} trail={trail}>
        <section aria-labelledby="register-state-heading" className="flex flex-col gap-3">
          <h1 className="text-3xl font-semibold tracking-tight break-words sm:text-4xl" id="register-state-heading">
            Inscription indisponible
          </h1>
          <p className="max-w-3xl text-[15px] leading-relaxed text-muted-foreground">{reason}</p>
        </section>
        <Card className="gap-4 rounded-2xl p-5">
          <div className="flex flex-wrap gap-3">
            <ActionLink emphasis="secondary" href={listHref}>Retour aux membres</ActionLink>
            <ActionLink emphasis="secondary" href={dashboardReturnHref(organization.id)}>Retour au tableau de bord</ActionLink>
          </div>
        </Card>
      </MembersWorkspace>
    );
  }

  if (!plansResult.ok) return <MemberFailure failure={plansResult.failure} />;
  if (plansResult.data.items.some((item) => item.organizationId.toLowerCase() !== organizationId.toLowerCase() || !item.isActive)) {
    return <MemberFailure failure="contract-error" />;
  }

  const attemptScope = createHash("sha256")
    .update(JSON.stringify([plansResult.identityId, organization.id]))
    .digest("hex");
  const recovery = <PendingRegistrationReceipt key={attemptScope} attemptScope={attemptScope} organizationId={organization.id} sites={organization.sites} />;

  if (plansResult.data.items.length === 0) {
    const isOwner = organization.role === "owner";
    return (
      <MembersWorkspace organization={organization} workspace={workspace} trail={trail}>
        <h1 className="text-3xl font-semibold tracking-tight break-words sm:text-4xl">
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
      </MembersWorkspace>
    );
  }

  return (
    <MembersWorkspace organization={organization} workspace={workspace} trail={trail}>
      <CheckoutWorkspace capabilities={checkoutCapabilities(organization)}>
      <section aria-labelledby="register-heading" className="flex flex-col gap-3">
        <h1 className="text-3xl font-semibold tracking-tight break-words sm:text-4xl" id="register-heading">
          Nouveau membre et encaissement
        </h1>
        <p className="max-w-3xl text-[15px] leading-relaxed text-muted-foreground">
          Un seul écran : informations du membre, formule et confirmation de l’encaissement. Le reçu apparaît après la confirmation.
        </p>
      </section>

      <Card className="max-w-2xl gap-4 rounded-2xl p-5 sm:p-7">
        <RegisterCollectWorkspace
          key={attemptScope}
          attemptScope={attemptScope}
          cashPinRequired={organization.cashPinRequired}
          hasCashPin={organization.hasCashPin}
          listHref={listHref}
          organizationId={organization.id}
          plans={plansResult.data.items.map(({ id, name, price, durationMonths }) => ({ id, name, price, durationMonths }))}
          plansFetchedAt={plansFetchedAt}
          sessionRevision={(await cookies()).get(SESSION_REVISION_COOKIE)?.value ?? null}
          sites={organization.sites.map(({ id, name, timezone }) => ({ id, name, timezone }))}
        />
      </Card>
      </CheckoutWorkspace>
    </MembersWorkspace>
  );
}
