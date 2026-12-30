"use client";

import { useRouter } from "next/navigation";
import { useRef, useState } from "react";
import { EmptyState } from "@/components/empty-state";
import { StatusPill } from "@/components/status";
import { Button } from "@/components/ui/button";
import { currentSessionRevision } from "@/lib/auth/session-revision";
import { MOROCCO_TIME_ZONE, formatMad } from "@/lib/format";
import type { StatusTone } from "@/lib/ui/presentation";
import { markDashboardDataChanged } from "@/lib/view-data/route-freshness";
import { recordListClass } from "../_components/record-ui";
import { siteToday } from "../deadlines/receipt";
import {
  audienceLabels, copyOf, datesText, draftOf, emptyDraft, reductionText, resultText,
  type Offer, type OfferChange, type OfferDraft, type OfferOutcome, type OfferState, type OfferTerms,
} from "./contracts";
import { OfferChangeDialog } from "./offer-change-dialog";
import { OfferFormDialog } from "./offer-form-dialog";

const stateLabels: Record<OfferState, { label: string; tone: StatusTone }> = {
  active: { label: "En cours", tone: "positive" },
  planned: { label: "Prévue", tone: "caution" },
  ended: { label: "Terminée", tone: "neutral" },
};

const changeNotices: Record<OfferChange, string> = {
  start: "Offre démarrée.",
  stop: "Offre arrêtée.",
  delete: "Offre supprimée.",
};

type Opened =
  | { kind: "form"; title: string; offerId: string | null; draft: OfferDraft; plans: Offer["plans"] }
  | { kind: "change"; offer: Offer; change: OfferChange };

function OfferPrices({ offer }: { offer: Offer }) {
  if (offer.state === "ended") return <p className="text-sm break-words text-muted-foreground">{offer.plans.map(({ name }) => name).join(", ")}</p>;
  return (
    <ul aria-label={`Prix de l’offre ${offer.name}`} className="space-y-1 text-sm">
      {offer.plans.map((plan) => (
        <li className="flex flex-wrap items-baseline gap-x-2" key={plan.id}>
          <span className="min-w-0 break-words">{plan.isActive ? plan.name : `${plan.name} (inactive)`}</span>
          {plan.offerPriceMinor === null
            ? <span className="text-warning-foreground">Pas de réduction : le prix de cette formule a changé.</span>
            : <span className="tabular-nums"><strong className="font-semibold">{formatMad(plan.offerPriceMinor)}</strong> <span className="text-muted-foreground">au lieu de {formatMad(plan.priceMinor)}</span></span>}
        </li>
      ))}
    </ul>
  );
}

export function PromotionsWorkspace({ changeAction, firstPage, offers, organizationId, readOnly, saveAction }: {
  changeAction: (organizationId: string, offerId: string, change: OfferChange) => Promise<OfferOutcome>;
  firstPage: boolean;
  offers: Offer[];
  organizationId: string;
  readOnly: boolean;
  saveAction: (organizationId: string, offerId: string | null, terms: OfferTerms) => Promise<OfferOutcome>;
}) {
  const router = useRouter();
  const heading = useRef<HTMLHeadingElement>(null);
  const opener = useRef<HTMLElement | null>(null);
  const [opened, setOpened] = useState<Opened | null>(null);
  const [notice, setNotice] = useState("");

  function open(next: Opened) {
    opener.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    setNotice("");
    setOpened(next);
  }

  function refresh() {
    markDashboardDataChanged({ sessionRevision: currentSessionRevision(), organizationId });
    router.refresh();
  }

  function finish(message: string) {
    opener.current = heading.current;
    setOpened(null);
    setNotice(message);
    refresh();
  }

  const dialog = {
    onClose: () => setOpened(null),
    onCloseAutoFocus: (event: Event) => {
      event.preventDefault();
      (opener.current?.isConnected ? opener.current : heading.current)?.focus();
    },
    onStale: refresh,
    organizationId,
  };

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h2 className="text-lg font-semibold outline-none" ref={heading} tabIndex={-1}>Offres de la salle</h2>
        {readOnly ? null : (
          <Button
            className="w-full sm:w-auto"
            onClick={() => open({ kind: "form", title: "Nouvelle offre", offerId: null, draft: emptyDraft, plans: [] })}
            size="operational"
            type="button"
          >
            Créer une offre
          </Button>
        )}
      </div>
      <p className="text-sm empty:sr-only" role="status">{notice}</p>
      {offers.length === 0 ? (
        firstPage
          ? <EmptyState description="Vos offres prévues, en cours et terminées apparaîtront ici." title="Aucune offre pour le moment" />
          : <EmptyState description="Revenez à la page précédente pour voir vos offres." title="Aucune offre sur cette page" />
      ) : (
        <ul className={recordListClass}>
          {offers.map((offer) => {
            const { label, tone } = stateLabels[offer.state];
            const result = offer.state === "planned" && offer.uses === 0 ? null : resultText(offer);
            const action = (text: string, next: () => Opened) => (
              <Button aria-label={`${text} l’offre ${offer.name}`} onClick={() => open(next())} size="operational" type="button" variant="outline">{text}</Button>
            );
            return (
              <li className="space-y-3 px-4 py-4 sm:px-5" key={offer.id}>
                <div className="flex flex-wrap items-start justify-between gap-2">
                  <h3 className="min-w-0 font-medium wrap-anywhere">{offer.name}</h3>
                  <StatusPill label={label} tone={tone} />
                </div>
                <p className="text-sm text-muted-foreground">
                  {reductionText(offer)} · {audienceLabels[offer.audience]} · {datesText(offer)}
                </p>
                <OfferPrices offer={offer} />
                {result ? <p className="text-sm font-medium tabular-nums">{result}</p> : null}
                {readOnly ? null : (
                  <div className="flex flex-wrap gap-2">
                    {offer.state === "planned" ? action("Démarrer", () => ({ kind: "change", offer, change: "start" })) : null}
                    {offer.state === "active" ? action("Arrêter", () => ({ kind: "change", offer, change: "stop" })) : null}
                    {offer.state === "ended" ? null : action("Modifier", () => ({ kind: "form", title: "Modifier l’offre", offerId: offer.id, draft: draftOf(offer), plans: offer.plans }))}
                    {action("Copier", () => ({ kind: "form", title: "Copier l’offre", offerId: null, draft: copyOf(offer, siteToday(MOROCCO_TIME_ZONE)), plans: offer.plans.filter(({ isActive }) => isActive) }))}
                    {offer.state === "active" || offer.uses > 0 ? null : action("Supprimer", () => ({ kind: "change", offer, change: "delete" }))}
                  </div>
                )}
              </li>
            );
          })}
        </ul>
      )}
      {opened?.kind === "form" ? (
        <OfferFormDialog
          {...dialog}
          draft={opened.draft}
          offerPlans={opened.plans}
          onSaved={() => finish("Offre enregistrée.")}
          save={(terms) => saveAction(organizationId, opened.offerId, terms)}
          title={opened.title}
        />
      ) : null}
      {opened?.kind === "change" ? (
        <OfferChangeDialog
          {...dialog}
          change={opened.change}
          name={opened.offer.name}
          onDone={() => finish(changeNotices[opened.change])}
          run={() => changeAction(organizationId, opened.offer.id, opened.change)}
        />
      ) : null}
    </div>
  );
}
