"use client";

import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";
import { createContext, useContext, useEffect, useRef, useState, useTransition, type FormEvent, type ReactNode } from "react";
import { useRouter } from "next/navigation";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { CodeButton } from "../deadlines/checkout-triggers";
import { useCheckoutWorkspace } from "../deadlines/checkout-workspace";
import { formatMad } from "@/lib/format";
import { initialReverseDialogState, reverseDialogOpenToggled, reversalDisplayNotice, reversalPinDemandResolved, reversalPinSetupNeeded, reverseDialogPinShown, submitReversal, type ReverseDialogState } from "./reverse-dialog-flow";

type PaymentSelection = { paymentId: string; amountMinor: string };
type ReversalSelection = PaymentSelection & { trigger: HTMLButtonElement };

const OpenReversal = createContext<((selection: ReversalSelection) => void) | null>(null);

export function ReversePaymentController({ organizationId, cashPinRequired, hasCashPin, children }: {
  organizationId: string;
  cashPinRequired: boolean;
  hasCashPin: boolean;
  children: ReactNode;
}) {
  const [selection, setSelection] = useState<ReversalSelection | null>(null);
  return (
    <OpenReversal.Provider value={setSelection}>
      {children}
      {selection && <ReversePaymentDialog {...selection} organizationId={organizationId} cashPinRequired={cashPinRequired} hasCashPin={hasCashPin} onClose={() => setSelection(null)} />}
    </OpenReversal.Provider>
  );
}

export function ReversePaymentTrigger({ paymentId, amountMinor }: PaymentSelection) {
  const open = useContext(OpenReversal);
  return (
    <Button aria-haspopup="dialog" className="h-9 px-3 text-sm max-sm:h-11" type="button" variant="outline"
      onClick={event => open?.({ paymentId, amountMinor, trigger: event.currentTarget })}>
      Corriger
    </Button>
  );
}

function ReversePaymentDialog({ organizationId, paymentId, amountMinor, cashPinRequired, hasCashPin, trigger, onClose }: ReversalSelection & {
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
    if (demandResolved) pinRef.current?.focus();
  }, [demandResolved]);

  function setOpen(next: boolean) {
    if (!reverseDialogOpenToggled(state, next, pending).open) onClose();
  }

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (pending || done) return;
    const data = new FormData(event.currentTarget);
    const reason = String(data.get("reason") ?? "");
    const pin = pinShown ? String(data.get("pin") ?? "") : null;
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
      if (outcome.kind === "recorded") router.refresh();
    });
  }

  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogContent
        onCloseAutoFocus={event => {
          event.preventDefault();
          (trigger.isConnected ? trigger : document.getElementById("payments-region"))?.focus();
        }}
        lang="fr-MA" className="max-h-[90dvh] p-6 sm:max-w-md">
        <DialogTitle className="text-xl font-semibold">Corriger ce règlement</DialogTitle>
        <DialogDescription className="my-2 text-sm text-muted-foreground">
          Espèces · {formatMad(amountMinor) || "Montant indisponible"} · reçu {paymentId}
        </DialogDescription>
        {needsSetup && !attempt && (
          <div className="my-3 flex min-w-0 flex-col items-start gap-2">
            <p className="text-sm text-muted-foreground">Aucun code de caisse n’est encore enregistré pour votre compte.</p>
            <CodeButton />
          </div>
        )}
        <form onSubmit={submit} className="mt-4 space-y-4">
          <label className="block">
            Motif de correction
            <Input name="reason" required maxLength={500} readOnly={pending || done || !!attempt} />
          </label>
          {pinShown && (
            <label className="block">
              Code de caisse
              <Input name="pin" ref={pinRef} type="password" inputMode="numeric" pattern="[0-9]{4}" minLength={4} maxLength={4} autoComplete="off" required readOnly={pending || done || !!attempt} />
            </label>
          )}
          <p role="status" aria-live="polite">{pending ? "Enregistrement…" : displayNotice}</p>
          <div className="flex flex-wrap gap-2">
            {!done && <Button type="submit" disabled={pending}>{attempt ? "Vérifier la correction" : "Confirmer la correction"}</Button>}
            <Button type="button" variant="outline" disabled={pending || !!attempt} onClick={() => setOpen(false)}>
              {done ? "Fermer" : "Annuler"}
            </Button>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  );
}
