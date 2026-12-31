"use client";

import { useRouter } from "next/navigation";
import { useEffect, useEffectEvent, useRef, useState } from "react";
import { StatusPill } from "@/components/status";
import { Button } from "@/components/ui/button";
import { formatMad } from "@/lib/format";
import { recordListClass } from "../../_components/record-ui";
import type { CheckoutTask } from "../../deadlines/checkout-capabilities";
import { PeriodCashButton } from "../../deadlines/checkout-triggers";
import { useCheckoutWorkspace } from "../../deadlines/checkout-workspace";
import { CorrectionButton } from "../../payments/correction-button";
import { cashStillDue, correctionLinkTexts } from "../../payments/correction-contract";
import { MEMBER_PAYMENTS_LIMIT, MEMBER_PAYMENTS_PATH, parseMemberPaymentsOutcome, type MemberPaymentsOutcome } from "../member-payments";
import { NO_PAYMENTS_RIGHT } from "../profile-texts";

async function readPayments(organizationId: string, memberId: string, signal: AbortSignal): Promise<MemberPaymentsOutcome> {
  try {
    const response = await fetch(MEMBER_PAYMENTS_PATH, {
      method: "POST",
      cache: "no-store",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ organizationId, memberId }),
      signal,
    });
    if (!response.ok) return { result: "unavailable" };
    const answer: unknown = await response.json();
    return parseMemberPaymentsOutcome(answer);
  } catch {
    return { result: "unavailable" };
  }
}

function statusText(outcome: MemberPaymentsOutcome): string {
  if (outcome.result === "unavailable") return "";
  if (outcome.result === "denied") {
    return outcome.reason === "session" ? "Votre session est terminée. Reconnectez-vous." : NO_PAYMENTS_RIGHT;
  }
  const count = outcome.payments.length;
  if (count === 0) return "Aucun paiement enregistré pour ce membre.";
  if (outcome.hasMore) return `Seuls les ${MEMBER_PAYMENTS_LIMIT} paiements les plus récents sont affichés.`;
  return count === 1 ? "1 paiement affiché." : `${count} paiements affichés.`;
}

export function MemberPayments({ organizationId, memberId, target }: {
  organizationId: string;
  memberId: string;
  target: Omit<Extract<CheckoutTask, { kind: "cash" }>["row"], "periodId" | "membershipId">;
}) {
  const router = useRouter();
  const version = useCheckoutWorkspace()?.paymentsVersion ?? 0;
  const heading = useRef<HTMLHeadingElement>(null);
  const [attempt, setAttempt] = useState(0);
  const [loaded, setLoaded] = useState<{ key: string; outcome: MemberPaymentsOutcome } | null>(null);
  const key = `${attempt}:${version}`;
  const loading = attempt > 0 && loaded?.key !== key;
  const outcome = loaded?.outcome;
  const refreshAccess = useEffectEvent(() => router.refresh());

  useEffect(() => {
    if (attempt === 0) return;
    const controller = new AbortController();
    void readPayments(organizationId, memberId, controller.signal).then((next) => {
      if (controller.signal.aborted) return;
      setLoaded({ key, outcome: next });
      if (next.result === "denied") refreshAccess();
    });
    return () => controller.abort();
  }, [attempt, key, organizationId, memberId]);

  function load() {
    heading.current?.focus();
    setAttempt((current) => current + 1);
  }

  return <section aria-busy={loading} aria-labelledby="member-payments-title" className="flex min-w-0 flex-col gap-3">
    <h2 className="text-lg font-semibold outline-none" id="member-payments-title" ref={heading} tabIndex={-1}>Paiements</h2>
    {attempt === 0 ? <Button className="self-start" onClick={load} size="operational" type="button" variant="outline">Voir les paiements</Button> : null}
    <p className="text-sm text-muted-foreground empty:sr-only" role="status">{loading ? "Chargement des paiements…" : outcome ? statusText(outcome) : ""}</p>
    {!loading && outcome?.result === "unavailable" ? <div className="flex flex-wrap items-center gap-3">
      <p className="text-sm text-danger-foreground" role="alert">Les paiements n’ont pas pu être chargés.</p>
      <Button onClick={load} size="operational" type="button" variant="outline">Réessayer</Button>
    </div> : null}
    {outcome?.result === "ready" && outcome.payments.length ? <ul className={recordListClass}>
      {outcome.payments.map((payment) => {
        const cashDue = cashStillDue(payment.correction);
        return <li className="flex flex-wrap items-center justify-between gap-3 px-4 py-3 text-sm sm:px-5" key={payment.id}>
        <div className="min-w-0">
          <p className="flex flex-wrap items-center gap-x-3 gap-y-1.5">
            <span className="font-medium tabular-nums">{formatMad(payment.amountMinor)}</span>
            {" "}
            <StatusPill label={payment.reversed ? "Inversé" : "Encaissé"} tone={payment.reversed ? "caution" : "positive"} />
            {cashDue ? <StatusPill label={`À rendre : ${formatMad(cashDue)}`} tone="caution" /> : null}
          </p>
          <p className="mt-0.5 text-muted-foreground tabular-nums">{payment.receiptNumber ? `Reçu n° ${payment.receiptNumber} · ` : ""}Encaissé le {payment.receivedAtText}</p>
          {payment.insuranceAmountMinor ? <p className="mt-0.5 text-muted-foreground tabular-nums">{payment.periodId || payment.feesAmountMinor ? `Dont assurance : ${formatMad(payment.insuranceAmountMinor)}` : "Assurance seule"}</p> : null}
          {payment.feesAmountMinor ? <p className="mt-0.5 text-muted-foreground tabular-nums">{payment.periodId || payment.insuranceAmountMinor ? `Dont frais : ${formatMad(payment.feesAmountMinor)}` : "Frais seuls"}</p> : null}
          {correctionLinkTexts(payment.correction).map((text) => <p className="mt-0.5 text-muted-foreground tabular-nums" key={text}>{text}</p>)}
        </div>
        {payment.reversed || !payment.periodId ? <CorrectionButton amountMinor={payment.amountMinor} cancelled={payment.reversed} paymentId={payment.id} receiptNumber={payment.receiptNumber ?? undefined} />
          : <PeriodCashButton paymentState="paid" target={{ ...target, periodId: payment.periodId }} />}
      </li>;
      })}
    </ul> : null}
  </section>;
}
