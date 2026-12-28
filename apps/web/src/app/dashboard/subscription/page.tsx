import { AlertTriangle, CalendarClock, CreditCard, Users } from "lucide-react";

import { ActionLink } from "@/components/actions";
import { AppScreen } from "@/components/app-screen";
import { EmptyState } from "@/components/empty-state";
import { GymtrackWhatsappContact } from "@/components/gymtrack-whatsapp-contact";
import { PageHeader } from "@/components/page-header";
import { StatusPill } from "@/components/status";
import { Card } from "@/components/ui/card";
import { createCustomerApiRequester } from "@/lib/api/customer-api";
import { formatSiteDate } from "@/lib/format";
import { APP_EYEBROW } from "@/lib/ui/presentation";
import { cn } from "@/lib/utils";
import { WorkspaceScopeClear } from "../_components/dashboard-shell";
import { WorkspaceRefusal, resolveRefusedWorkspace } from "../_components/workspace-refusal";
import { WorkspaceShell } from "../_components/workspace-shell";
import { selectedOrganization, selectedOwnerRead } from "../_lib/selected-organization";
import { RetryLedger } from "../payments/ledger-retry";
import { classifyMemberUsage, memberUsageHint } from "../members/member-limit";
import { memberListHref } from "../members/contracts";
import {
  SUBSCRIPTION_PATH,
  formatSubscriptionPrice,
  ownerSubscriptionResponse,
  subscriptionReminderCopy,
  subscriptionStatePresentation,
  type OwnerSubscriptionResponse,
} from "./contracts";

export const dynamic = "force-dynamic";

interface SubscriptionSearchParams {
  organization?: string | string[];
}

export default async function SubscriptionPage({
  searchParams,
}: {
  searchParams: Promise<SubscriptionSearchParams>;
}) {
  const params = await searchParams;
  const request = createCustomerApiRequester();
  if (typeof params.organization !== "string") {
    await selectedOrganization(undefined, SUBSCRIPTION_PATH, request);
    return <Unavailable />;
  }

  const selection = await selectedOwnerRead(params.organization, SUBSCRIPTION_PATH, request, (organizationId) =>
    request<OwnerSubscriptionResponse>({
      path: "/subscription",
      organizationId,
      validateResponse: ownerSubscriptionResponse,
    }));

  if ("failure" in selection) {
    if (selection.failure === "forbidden") {
      const refused = await resolveRefusedWorkspace(params.organization, request, selection);
      if (refused) {
        return (
          <WorkspaceRefusal
            organization={refused.organization}
            workspace={refused.workspace}
            page="subscription"
            title="Mon abonnement indisponible"
          />
        );
      }
    }
    return (
      <Unavailable
        denied={selection.failure === "forbidden"}
        retry={selection.failure !== "forbidden" && selection.failure !== "validation"}
      />
    );
  }

  const { organization } = selection;
  const workspace = selection.result.workspace;
  const subscription = selection.result.data.subscription;
  const reminder = subscriptionReminderCopy(subscription);
  const badge = subscription ? subscriptionStatePresentation(subscription.state) : null;
  const usage = subscription
    ? classifyMemberUsage(subscription.membersUsed, subscription.memberLimit)
    : null;
  const usagePercent = usage?.percent ?? null;
  const usageHint = subscription ? memberUsageHint(subscription.membersUsed, subscription.memberLimit) : null;

  return (
    <WorkspaceShell organization={organization} workspace={workspace}>
      <section
        id="subscription-region"
        tabIndex={-1}
        lang="fr-MA"
        aria-labelledby="subscription-heading"
        className="flex flex-col gap-5"
      >
        <PageHeader
          description="Consultez votre formule GymTrack, votre tarif, votre utilisation et la date de fin de votre abonnement."
          headingId="subscription-heading"
          title="Mon abonnement"
        />

        {reminder ? (
          <section
            aria-labelledby="subscription-page-reminder-heading"
            role="status"
            className={cn(
              "flex items-start gap-3 rounded-2xl border px-4 py-4 sm:px-5",
              reminder.kind === "expired"
                ? "border-destructive/35 bg-destructive/8"
                : "border-amber-500/35 bg-amber-500/10",
            )}
          >
            <span
              aria-hidden="true"
              className={cn(
                "mt-0.5 flex size-8 shrink-0 items-center justify-center rounded-full",
                reminder.kind === "expired"
                  ? "bg-destructive/15 text-destructive"
                  : "bg-amber-500/20 text-amber-700 dark:text-amber-300",
              )}
            >
              <AlertTriangle className="size-4" />
            </span>
            <div className="flex min-w-0 flex-col gap-1">
              <h2 className="text-sm font-semibold" id="subscription-page-reminder-heading">
                {reminder.title}
              </h2>
              <p className="text-sm leading-relaxed text-muted-foreground">{reminder.body}</p>
            </div>
          </section>
        ) : null}

        {!subscription ? (
          <EmptyState
            title="Aucun abonnement configuré"
            description="Votre salle n’a pas encore de formule GymTrack associée. Contactez l’équipe GymTrack pour activer votre abonnement."
            action={<GymtrackWhatsappContact context="subscription" gymName={organization.name} />}
          />
        ) : (
          <>
            <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
              <Card className="flex flex-col gap-3 rounded-2xl p-5">
                <div className="flex items-center justify-between gap-2">
                  <span className="flex items-center gap-2 text-sm font-medium text-muted-foreground">
                    <CreditCard aria-hidden="true" className="size-4" />
                    Formule et tarif
                  </span>
                  {badge ? <StatusPill label={badge.label} tone={badge.tone} /> : null}
                </div>
                <p className="text-2xl font-semibold tracking-tight break-words">{subscription.planName}</p>
                <p className="text-base font-medium text-foreground tabular-nums">
                  {formatSubscriptionPrice(subscription.priceMinor, subscription.durationMonths)}
                </p>
              </Card>

              <Card className="flex flex-col gap-3 rounded-2xl p-5">
                <span className="flex items-center gap-2 text-sm font-medium text-muted-foreground">
                  <Users aria-hidden="true" className="size-4" />
                  Membres utilisés
                </span>
                <p className="text-2xl font-semibold tracking-tight tabular-nums">
                  {subscription.membersUsed}
                  {subscription.memberLimit !== null ? (
                    <span className="text-base font-normal text-muted-foreground">
                      {" "}/ {subscription.memberLimit}
                    </span>
                  ) : null}
                </p>
                {subscription.memberLimit !== null && usagePercent !== null ? (
                  <div className="flex flex-col gap-1.5">
                    <div
                      role="progressbar"
                      aria-label="Utilisation des membres"
                      aria-valuenow={subscription.membersUsed}
                      aria-valuemin={0}
                      aria-valuemax={subscription.memberLimit}
                      className="h-2 w-full overflow-hidden rounded-full bg-muted"
                    >
                      <div
                        className={cn(
                          "h-full rounded-full transition-all",
                          usage?.severity === "exceeded" || usage?.severity === "reached"
                            ? "bg-destructive"
                            : usage?.severity === "high" || usage?.severity === "warning"
                              ? "bg-amber-500"
                              : "bg-primary",
                        )}
                        style={{ width: `${usagePercent}%` }}
                      />
                    </div>
                    <p className="text-xs text-muted-foreground">
                      {usageHint}
                    </p>
                    {usage && (usage.severity === "high" || usage.severity === "reached" || usage.severity === "exceeded") ? (
                      <ActionLink href={memberListHref(organization.id)} emphasis="secondary" className="mt-1 self-start text-xs">
                        Gérer mes membres
                      </ActionLink>
                    ) : null}
                  </div>
                ) : (
                  <p className="text-sm text-muted-foreground">Sans limite de membres</p>
                )}
              </Card>

              <Card className="flex flex-col gap-3 rounded-2xl p-5 sm:col-span-2 lg:col-span-1">
                <span className="flex items-center gap-2 text-sm font-medium text-muted-foreground">
                  <CalendarClock aria-hidden="true" className="size-4" />
                  Date de fin
                </span>
                <p className="text-2xl font-semibold tracking-tight tabular-nums">
                  {subscription.endsOn ? formatSiteDate(subscription.endsOn) : "Sans date de fin"}
                </p>
                <p className="text-sm text-muted-foreground">
                  {subscription.endsOn === null
                    ? "Aucun renouvellement planifié n’est requis."
                    : subscription.state === "expired"
                      ? "Abonnement arrivé à échéance."
                      : subscription.daysRemaining !== null && subscription.daysRemaining >= 0
                        ? subscription.daysRemaining === 0
                          ? "Échéance aujourd’hui."
                          : subscription.daysRemaining === 1
                            ? "1 jour restant."
                            : `${subscription.daysRemaining} jours restants.`
                        : "Date calculée selon le fuseau horaire de votre salle."}
                </p>
              </Card>
            </div>

            <Card className="flex flex-col gap-3 rounded-2xl bg-muted/40 p-5">
              <h2 className="text-base font-semibold">Comment renouveler votre abonnement ?</h2>
              <p className="text-sm leading-relaxed text-muted-foreground">
                Pour renouveler votre formule ou changer de plan, contactez directement l’équipe GymTrack.
                Dès que le renouvellement est enregistré, votre nouvelle date de fin apparaît ici automatiquement.
                Même après l’échéance, votre salle reste accessible pour enregistrer des membres et encaisser.
              </p>
              <GymtrackWhatsappContact
                context={
                  subscription.reminderKind === "expired"
                    ? "subscription_expired"
                    : subscription.reminderKind === "ending_soon"
                      ? "subscription_ending_soon"
                      : "subscription"
                }
                gymName={organization.name}
                planName={subscription.planName}
              />
            </Card>
          </>
        )}
      </section>
    </WorkspaceShell>
  );
}

function Unavailable({ denied = false, retry = false }: { denied?: boolean; retry?: boolean }) {
  return (
    <AppScreen eyebrow={APP_EYEBROW} width="wide">
      <WorkspaceScopeClear />
      <Card className="flex flex-col gap-4 rounded-2xl p-6">
        <div className="flex flex-col gap-1.5">
          <h1 className="text-xl font-semibold">
            {denied ? "Accès refusé" : "Mon abonnement temporairement indisponible"}
          </h1>
          <p className="text-sm leading-relaxed text-muted-foreground">
            {denied
              ? "Seul le propriétaire de la salle peut consulter les informations d’abonnement."
              : "Impossible de charger votre abonnement pour le moment. Réessayez dans un instant."}
          </p>
        </div>
        <div className="flex flex-wrap gap-2">
          {retry ? <RetryLedger /> : null}
          <ActionLink href="/dashboard" emphasis="secondary">Retour au tableau de bord</ActionLink>
        </div>
      </Card>
    </AppScreen>
  );
}
