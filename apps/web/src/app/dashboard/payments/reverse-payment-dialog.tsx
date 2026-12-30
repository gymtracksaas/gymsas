"use client";

import { Dialog, DialogActions, DialogContent, DialogHeader, focusWhenEnabled } from "@/components/ui/dialog";
import { useEffect, useRef, useState, useTransition, type FormEvent } from "react";
import { useRouter } from "next/navigation";
import { Button } from "@/components/ui/button";
import { operationalFieldClass } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { cashCodeCopy } from "../deadlines/cash-code-copy";
import { CodeButton } from "../deadlines/checkout-triggers";
import { useCheckoutWorkspace } from "../deadlines/checkout-workspace";
import { formatMad } from "@/lib/format";
import { currentSessionRevision } from "@/lib/auth/session-revision";
import { markDashboardDataChanged } from "@/lib/view-data/route-freshness";
import { initialReverseDialogState, reverseDialogOpenToggled, reversalDisplayNotice, reversalPinDemandResolved, reversalPinSetupNeeded, reverseDialogPinShown, submitReversal, type ReverseDialogState } from "./reverse-dialog-flow";

import type { ReversalSelection } from "./reverse-dialog";

export default function ReversePaymentDialog({ organizationId, paymentId, amountMinor, cashPinRequired, hasCashPin, trigger, onClose }: ReversalSelection & {
  organizationId: string;
  cashPinRequired: boolean;
  hasCashPin: boolean;
  onClose: () => void;
}) {
  const router = useRouter();
  const workspace = useCheckoutWorkspace();
  const codeSavedVersion = workspace?.codeSavedVersion ?? 0;
  const effectiveHasCashPin = workspace?.hasCashPin ?? hasCashPin;
  const [state, setState] = useState<ReverseDialogState>({ ...initialReverseDialogState, open: true });
  const [pending, startTransition] = useTransition();
  const [key] = useState(() => crypto.randomUUID());
  const { open, done, attempt } = state;
  const pinShown = reverseDialogPinShown(state, cashPinRequired);
  const needsSetup = reversalPinSetupNeeded(state, cashPinRequired, effectiveHasCashPin, codeSavedVersion);
  const demandResolved = reversalPinDemandResolved(state, codeSavedVersion);
  const displayNotice = reversalDisplayNotice(state, codeSavedVersion);
  const pinRef = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (!demandResolved) return;
    return focusWhenEnabled(pinRef.current);
  }, [demandResolved]);

  function setOpen(next: boolean) {
    if (!reverseDialogOpenToggled(state, next, pending).open) onClose();
  }

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (pending || done) return;
    const data = new FormData(event.currentTarget);
    const reason = String(data.get("reason") ?? "");
    const pin = pinShown && !attempt ? String(data.get("pin") ?? "") : null;
    event.currentTarget.querySelectorAll<HTMLInputElement>('input[type="password"]').forEach(input => { input.value = ""; });
    startTransition(async () => {
      const outcome = await submitReversal({ organizationId, paymentId, key, reason, pin, cashPinRequired, lockedAttempt: attempt });
      setState(current => ({
        ...current,
        attempt: outcome.kind === "uncertain" ? outcome.attempt : null,
        done: outcome.kind === "recorded",
        notice: outcome.notice,
        pinDemanded: current.pinDemanded || (outcome.kind === "refused" && outcome.pinDemanded),
        pinDemandVersion: outcome.kind === "refused" && outcome.pinDemanded ? codeSavedVersion : current.pinDemandVersion,
      }));
      if (outcome.kind === "recorded") {
        markDashboardDataChanged({ sessionRevision: currentSessionRevision(), organizationId });
        router.refresh();
      }
    });
  }

  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogContent
        onCloseAutoFocus={event => {
          event.preventDefault();
          (trigger.isConnected ? trigger : document.getElementById("payments-region"))?.focus();
        }}
        lang="fr-MA" className="sm:max-w-md">
        <DialogHeader
          closeLabel={null}
          description={<>Espèces · {formatMad(amountMinor) || "Montant indisponible"} · reçu {paymentId}</>}
          title="Corriger ce règlement"
        />
        {needsSetup && !attempt && (
          <div className="my-3 flex min-w-0 flex-col items-start gap-2">
            <p className="text-sm text-muted-foreground">Aucun code de caisse n’est encore enregistré pour votre compte.</p>
            <CodeButton />
          </div>
        )}
        <form onSubmit={submit} className="mt-2 space-y-4">
          {!done && <p className="text-sm text-muted-foreground">{cashCodeCopy.reversalEffect}</p>}
          <label className="block space-y-1.5 text-sm font-medium">
            <span className="block">Motif de correction</span>
            <Input className={operationalFieldClass} name="reason" required maxLength={500} readOnly={pending || done || !!attempt} />
          </label>
          {pinShown && !attempt && !done && (
            <label className="block space-y-1.5 text-sm font-medium">
              <span className="block">Code de caisse</span>
              <Input className={operationalFieldClass} name="pin" ref={pinRef} type="password" inputMode="numeric" pattern="[0-9]{4}" minLength={4} maxLength={4} autoComplete="off" required readOnly={pending} />
            </label>
          )}
          <p className="text-sm empty:sr-only" role="status" aria-live="polite">{pending ? "Enregistrement…" : displayNotice}</p>
          <DialogActions>
            <Button type="button" variant="outline" disabled={pending || !!attempt} onClick={() => setOpen(false)}>
              {done ? "Fermer" : "Annuler"}
            </Button>
            {!done && <Button type="submit" disabled={pending}>{attempt ? "Vérifier la correction" : "Confirmer la correction"}</Button>}
          </DialogActions>
        </form>
      </DialogContent>
    </Dialog>
  );
}
