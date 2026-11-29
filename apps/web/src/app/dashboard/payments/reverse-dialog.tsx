"use client";

import { Dialog } from "radix-ui";
import { useState, useTransition, type FormEvent } from "react";
import { useRouter } from "next/navigation";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { reverseCash } from "../deadlines/checkout-actions";
import { formatMad } from "../deadlines/receipt";
import { reverseValidationError } from "./contracts";

export function ReversePaymentDialog({ organizationId, paymentId, amountMinor, cashPinRequired }: {
  organizationId: string;
  paymentId: string;
  amountMinor: string;
  cashPinRequired: boolean;
}) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [pending, startTransition] = useTransition();
  const [notice, setNotice] = useState("");
  const [done, setDone] = useState(false);
  const [key] = useState(() => crypto.randomUUID());
  const pinShown = cashPinRequired;

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (pending || done) return;
    const data = new FormData(event.currentTarget);
    const reason = String(data.get("reason") ?? "");
    const pin = pinShown ? String(data.get("pin") ?? "") : null;
    const invalid = reverseValidationError(reason, pin, cashPinRequired);
    if (invalid) return setNotice(invalid);
    setNotice("");
    startTransition(async () => {
      try {
        const result = await reverseCash(organizationId, key, paymentId, reason.trim(), pin);
        if (!result.ok) {
          setNotice(result.code === "CASH_CODE_REQUIRED"
            ? "Un code de caisse à 4 chiffres est requis. Rouvrez cette fenêtre pour saisir votre code."
            : result.message);
          return;
        }
        setDone(true);
        setNotice("Correction enregistrée. Le reçu d’origine est conservé et marqué comme inversé.");
        router.refresh();
      } catch {
        setNotice("Réponse indisponible. Vérifiez le résultat en réessayant.");
      }
    });
  }

  return (
    <Dialog.Root open={open} onOpenChange={next => { if (!next && !pending) { setOpen(false); setDone(false); setNotice(""); } }}>
      <Dialog.Trigger asChild>
        <Button className="h-9 px-3 text-sm max-sm:h-11" type="button" variant="outline">Corriger</Button>
      </Dialog.Trigger>
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 z-40 bg-black/70" />
        <Dialog.Content className="fixed inset-x-0 bottom-0 z-50 max-h-[90dvh] overflow-y-auto rounded-t-2xl border bg-card p-6 shadow-xl sm:inset-auto sm:top-1/2 sm:left-1/2 sm:w-full sm:max-w-md sm:-translate-x-1/2 sm:-translate-y-1/2 sm:rounded-2xl">
          <Dialog.Title className="text-xl font-semibold">Corriger ce règlement</Dialog.Title>
          <Dialog.Description className="my-2 text-sm text-muted-foreground">
            Espèces · {formatMad(amountMinor) || "Montant indisponible"} · reçu {paymentId}
          </Dialog.Description>
          <form onSubmit={submit} className="mt-4 space-y-4">
            <label className="block">
              Motif de correction
              <Input name="reason" required maxLength={500} />
            </label>
            {pinShown && (
              <label className="block">
                Code de caisse
                <Input name="pin" type="password" inputMode="numeric" pattern="[0-9]{4}" minLength={4} maxLength={4} autoComplete="off" required />
              </label>
            )}
            <p role="status" aria-live="polite">{pending ? "Enregistrement…" : notice}</p>
            <div className="flex flex-wrap gap-2">
              {!done && <Button type="submit" disabled={pending}>Confirmer la correction</Button>}
              <Button type="button" variant="outline" disabled={pending} onClick={() => setOpen(false)}>
                {done ? "Fermer" : "Annuler"}
              </Button>
            </div>
          </form>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
