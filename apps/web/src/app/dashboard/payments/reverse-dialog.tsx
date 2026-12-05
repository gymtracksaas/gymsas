"use client";

import { Dialog } from "radix-ui";
import { useState, useTransition, type FormEvent } from "react";
import { useRouter } from "next/navigation";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { CodeButton } from "../deadlines/checkout-triggers";
import { formatMad } from "@/lib/format";
import { initialReverseDialogState, reverseDialogOpenToggled, reversalPinSetupNeeded, reverseDialogPinShown, submitReversal, type ReverseDialogState } from "./reverse-dialog-flow";

export function ReversePaymentDialog({ organizationId, paymentId, amountMinor, cashPinRequired, hasCashPin }: {
  organizationId: string;
  paymentId: string;
  amountMinor: string;
  cashPinRequired: boolean;
  hasCashPin: boolean;
}) {
  const router = useRouter();
  const [state, setState] = useState<ReverseDialogState>(initialReverseDialogState);
  const [pending, startTransition] = useTransition();
  const [key] = useState(() => crypto.randomUUID());
  const { open, done, notice, attempt } = state;
  const pinShown = reverseDialogPinShown(state, cashPinRequired);
  const needsSetup = reversalPinSetupNeeded(state, cashPinRequired, hasCashPin);

  function setOpen(next: boolean) {
    setState(current => reverseDialogOpenToggled(current, next, pending));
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
      }));
      if (outcome.kind === "recorded") router.refresh();
    });
  }

  return (
    <Dialog.Root open={open} onOpenChange={setOpen}>
      <Dialog.Trigger asChild>
        <Button className="h-9 px-3 text-sm max-sm:h-11" type="button" variant="outline">Corriger</Button>
      </Dialog.Trigger>
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 z-40 bg-black/70" />
        <Dialog.Content lang="fr-MA" className="fixed inset-x-0 bottom-0 z-50 max-h-[90dvh] overflow-y-auto rounded-t-2xl border bg-card p-6 shadow-xl sm:inset-auto sm:top-1/2 sm:left-1/2 sm:w-full sm:max-w-md sm:-translate-x-1/2 sm:-translate-y-1/2 sm:rounded-2xl">
          <Dialog.Title className="text-xl font-semibold">Corriger ce règlement</Dialog.Title>
          <Dialog.Description className="my-2 text-sm text-muted-foreground">
            Espèces · {formatMad(amountMinor) || "Montant indisponible"} · reçu {paymentId}
          </Dialog.Description>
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
                <Input name="pin" type="password" inputMode="numeric" pattern="[0-9]{4}" minLength={4} maxLength={4} autoComplete="off" required readOnly={pending || done || !!attempt} />
              </label>
            )}
            <p role="status" aria-live="polite">{pending ? "Enregistrement…" : notice}</p>
            <div className="flex flex-wrap gap-2">
              {!done && <Button type="submit" disabled={pending}>{attempt ? "Vérifier la correction" : "Confirmer la correction"}</Button>}
              <Button type="button" variant="outline" disabled={pending || !!attempt} onClick={() => setOpen(false)}>
                {done ? "Fermer" : "Annuler"}
              </Button>
            </div>
          </form>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
