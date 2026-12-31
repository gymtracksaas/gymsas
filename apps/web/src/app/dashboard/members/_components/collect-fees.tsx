"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { ReceiptShare } from "../../receipts/receipt-share";
import { detailedReceiptText } from "../../receipts/contracts";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { currentSessionRevision } from "@/lib/auth/session-revision";
import { formatMad } from "@/lib/format";
import { markDashboardDataChanged } from "@/lib/view-data/route-freshness";
import { FeeChoice, useFeeChoice } from "../../_components/fee-choice";
import type { FeeFields } from "../../_lib/fee-confirmation";
import { collectFees, type FeeAnswer } from "../fee-actions";

export function CollectFees({ organizationId, memberId, siteId, cashPinRequired }: {
  organizationId: string; memberId: string; siteId: string; cashPinRequired: boolean;
}) {
  const router = useRouter();
  const [key, setKey] = useState(() => crypto.randomUUID());
  const [answer, setAnswer] = useState<FeeAnswer>();
  const [notice, setNotice] = useState("");
  const [pin, setPin] = useState("");
  const [pending, startTransition] = useTransition();
  const [locked, setLocked] = useState<FeeFields>();
  const [pinFallback, setPinFallback] = useState(false);
  const quote = answer && "feeConfirmation" in answer ? answer.feeConfirmation : undefined;
  const receipt = answer && "receipt" in answer ? answer.receipt : undefined;
  const choice = useFeeChoice(quote);
  function submit() {
    const fields = locked ?? choice.fields;
    startTransition(async () => {
      try {
        const result = await collectFees(organizationId, memberId, siteId, key, fields, pin || undefined);
        setPin("");
        if (!result.ok) {
          setNotice(result.message);
          setLocked("uncertain" in result && result.uncertain ? fields : undefined);
          if ("code" in result && result.code === "CASH_CODE_REQUIRED") setPinFallback(true);
          return;
        }
        setNotice(quote && "feeConfirmation" in result.data ? "Les frais ont changé. Rien n’a été encaissé. Vérifiez votre choix." : "");
        if ("receipt" in result.data) markDashboardDataChanged({ sessionRevision: currentSessionRevision(), organizationId });
        setAnswer(result.data); setLocked(undefined);
      } catch {
        setLocked(fields); setNotice("Résultat non confirmé. Réessayez avec la même demande.");
      }
    });
  }
  function finish() {
    setKey(crypto.randomUUID());
    setAnswer(undefined);
    choice.clear();
    router.refresh();
  }
  return <section aria-label="Encaisser des frais" className="space-y-2 rounded-lg border p-3">
    {receipt ? <div role="status" className="space-y-1 text-sm">
      <p className="font-semibold">Reçu d’encaissement · {formatMad(receipt.amountMinor)}</p>
      {receipt.fees.map(fee => <p key={fee.id}>{fee.name} · {fee.quantity} × {formatMad(fee.unitMinor)} = {formatMad(fee.amountMinor)}</p>)}
      <p className="break-all">Reçu {receipt.receiptNumber ?? receipt.id}</p>
      {receipt.detail ? <>
        <p className="whitespace-pre-wrap break-words">{detailedReceiptText(receipt.detail)}</p>
        <ReceiptShare organizationId={organizationId} receipt={receipt.detail} immediate />
      </> : null}
      <Button type="button" size="operational" onClick={finish}>Terminer</Button>
    </div> : <>
      {quote && <FeeChoice choice={choice} canCollect disabled={pending || !!locked} />}
      {quote?.choices.length === 0 ? <p>Aucun frais disponible.</p> : null}
      {quote && (cashPinRequired || pinFallback) && choice.selected ? <label className="block">Code de caisse
        <Input type="password" inputMode="numeric" maxLength={4} autoComplete="off" value={pin} onChange={event => setPin(event.target.value)} disabled={pending} />
      </label> : null}
      <Button type="button" size="operational" disabled={pending || (!!quote && (!choice.selected || ((cashPinRequired || pinFallback) && !/^\d{4}$/.test(pin))))} onClick={submit}>
        {pending ? "Chargement…" : locked ? "Vérifier le résultat" : quote ? `Confirmer ${formatMad(choice.totalMinor)}` : "Encaisser des frais"}
      </Button>
    </>}
    {notice ? <p className="text-sm text-danger-foreground" role="alert">{notice}</p> : null}
  </section>;
}
