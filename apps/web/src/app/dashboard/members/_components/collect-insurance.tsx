"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { ReceiptShare } from "../../receipts/receipt-share";
import { detailedReceiptText } from "../../receipts/contracts";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { currentSessionRevision } from "@/lib/auth/session-revision";
import { formatMad, formatSiteDate } from "@/lib/format";
import { markDashboardDataChanged } from "@/lib/view-data/route-freshness";
import { collectInsurance, type InsuranceAnswer } from "../insurance-actions";

export function CollectInsurance({ organizationId, memberId, siteId, cashPinRequired }: {
  organizationId: string; memberId: string; siteId: string; cashPinRequired: boolean;
}) {
  const router = useRouter();
  const [key] = useState(() => crypto.randomUUID());
  const [answer, setAnswer] = useState<InsuranceAnswer>();
  const [notice, setNotice] = useState("");
  const [pin, setPin] = useState("");
  const [pending, startTransition] = useTransition();
  const [uncertain, setUncertain] = useState(false);
  const quote = answer && "quote" in answer ? answer.quote : undefined;
  const receipt = answer && "receipt" in answer ? answer.receipt : undefined;
  function submit() {
    startTransition(async () => {
      try {
        const result = await collectInsurance(organizationId, memberId, siteId, key, quote?.version, pin || undefined);
        if (!result.ok) {
          setNotice(result.message);
          setUncertain("uncertain" in result && result.uncertain === true);
          return;
        }
        if ("receipt" in result.data) markDashboardDataChanged({ sessionRevision: currentSessionRevision(), organizationId });
        setAnswer(result.data); setNotice(""); setPin(""); setUncertain(false);
      } catch {
        setNotice("Résultat non confirmé. Réessayez avec la même demande avant tout nouvel encaissement.");
        setUncertain(true);
      }
    });
  }
  return <section aria-label="Encaisser l’assurance" className="space-y-2 rounded-lg border p-3">
    {receipt ? <div role="status" className="space-y-1 text-sm">
      <p className="font-semibold">Reçu d’assurance · {formatMad(receipt.amountMinor)}</p>
      <p>Du {formatSiteDate(receipt.startsOn)} {receipt.endsOn ? `au ${formatSiteDate(receipt.endsOn)}` : "à vie"}</p>
      <p className="break-all">Reçu {receipt.receiptNumber ?? receipt.paymentId}</p>
      {receipt.detail ? <>
        <p className="whitespace-pre-wrap break-words">{detailedReceiptText(receipt.detail)}</p>
        <ReceiptShare organizationId={organizationId} receipt={receipt.detail} immediate />
      </> : null}
      <Button type="button" size="operational" onClick={() => router.refresh()}>Terminer</Button>
    </div> : <>
      {quote && <div className="space-y-2 text-sm">
        <p>Assurance : <strong>{formatMad(quote.amountMinor)}</strong></p>
        <p>Du {formatSiteDate(quote.startsOn)} {quote.endsOn ? `au ${formatSiteDate(quote.endsOn)}` : "à vie"}</p>
        {cashPinRequired ? <label className="block">Code de caisse
          <Input type="password" inputMode="numeric" maxLength={4} autoComplete="off" value={pin} onChange={event => setPin(event.target.value)} disabled={pending} />
        </label> : null}
      </div>}
      <Button type="button" size="operational" disabled={pending || (!!quote && cashPinRequired && !/^\d{4}$/.test(pin))} onClick={submit}>
        {pending ? "Chargement…" : uncertain ? "Vérifier le résultat" : quote ? `Confirmer ${formatMad(quote.amountMinor)}` : "Encaisser l’assurance"}
      </Button>
      {answer && "status" in answer ? <p className="text-sm" role="status">{answer.status === "covered" ? "Ce membre est déjà assuré." : answer.status === "disabled" ? "L’assurance n’est pas activée." : "La couverture existante empêche un nouvel encaissement."}</p> : null}
    </>}
    {notice ? <p className="text-sm text-danger-foreground" role="alert">{notice}</p> : null}
  </section>;
}
