"use client";

import { useState, useTransition } from "react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogActions, DialogClose, DialogContent, DialogHeader, DialogTrigger } from "@/components/ui/dialog";
import { resetStaffCashPin, setCashPinPolicy } from "./pin-actions";

const CATCH_ALL_MESSAGE = "L’opération est indisponible. Vérifiez votre accès et réessayez.";

export function CashPinToggle({ organizationId, cashPinRequired: initialRequired }: {
  organizationId: string;
  cashPinRequired: boolean;
}) {
  const [prevInitial, setPrevInitial] = useState(initialRequired);
  const [cashPinRequired, setCashPinRequired] = useState(initialRequired);
  if (prevInitial !== initialRequired) {
    setPrevInitial(initialRequired);
    setCashPinRequired(initialRequired);
  }
  const [pending, startTransition] = useTransition();
  const [notice, setNotice] = useState("");
  function toggle() {
    if (pending) return;
    const next = !cashPinRequired;
    startTransition(async () => {
      try {
        const result = await setCashPinPolicy(organizationId, next);
        if (!result.ok) return setNotice(result.message);
        setCashPinRequired(result.data.cashPinRequired);
        setNotice(result.data.cashPinRequired === next
          ? next ? "Les encaissements demandent maintenant le code à 4 chiffres." : "Les encaissements ne demandent plus de code."
          : "Le réglage a été modifié ailleurs. Cette page affiche maintenant l’état actuel.");
      } catch {
        setNotice(CATCH_ALL_MESSAGE);
      }
    });
  }
  return (
    <div className="flex min-w-0 flex-col items-start gap-3">
      <p className="text-sm leading-relaxed text-muted-foreground">
        {cashPinRequired
          ? "Les encaissements et les corrections demandent le code personnel à 4 chiffres de l’encaisseur. Une personne sans code doit d’abord en créer un."
          : "Les encaissements ne demandent pas de code. Activez le code pour que chaque encaisseur confirme avec son code personnel à 4 chiffres."}
      </p>
      {cashPinRequired ? (
        <Dialog>
          <DialogTrigger asChild>
            <Button className="min-h-11" disabled={pending} type="button" variant="outline">
              Désactiver le code de caisse
            </Button>
          </DialogTrigger>
          <DialogContent>
            <DialogHeader
              title="Désactiver le code de caisse ?"
              description="Les encaissements et les corrections ne demanderont plus le code personnel à 4 chiffres."
            />
            <DialogActions>
              <DialogClose asChild>
                <Button type="button" variant="outline">Annuler</Button>
              </DialogClose>
              <DialogClose asChild>
                <Button disabled={pending} type="button" variant="destructive" onClick={toggle}>
                  Confirmer la désactivation
                </Button>
              </DialogClose>
            </DialogActions>
          </DialogContent>
        </Dialog>
      ) : (
        <Button className="min-h-11" disabled={pending} type="button" variant="outline" onClick={toggle}>
          Activer le code de caisse
        </Button>
      )}
      <p aria-live="polite" role="status" className="text-sm text-muted-foreground">
        {pending ? "Enregistrement…" : notice}
      </p>
    </div>
  );
}

export function ResetCashPinButton({ organizationId, staffMembershipId }: {
  organizationId: string;
  staffMembershipId: string;
}) {
  const [armed, setArmed] = useState(false);
  const [pending, startTransition] = useTransition();
  const [notice, setNotice] = useState("");
  function reset() {
    if (pending) return;
    startTransition(async () => {
      try {
        const result = await resetStaffCashPin(organizationId, staffMembershipId);
        if (!result.ok) return setNotice(result.message);
        setArmed(false);
        setNotice("Le code de caisse a été réinitialisé. La personne peut en créer un nouveau avec son mot de passe.");
      } catch {
        setNotice(CATCH_ALL_MESSAGE);
      }
    });
  }
  return (
    <div className="flex min-w-0 flex-col items-start gap-2">
      <div className="flex min-w-0 flex-wrap items-center gap-2">
        {armed ? (
          <>
            <Button className="min-h-11" disabled={pending} type="button" variant="destructive" onClick={reset}>
              Confirmer la réinitialisation
            </Button>
            <Button className="min-h-11" disabled={pending} type="button" variant="outline" onClick={() => setArmed(false)}>
              Annuler
            </Button>
          </>
        ) : (
          <Button className="min-h-11" disabled={pending} type="button" variant="outline" onClick={() => { setNotice(""); setArmed(true); }}>
            Réinitialiser le code de caisse
          </Button>
        )}
      </div>
      <p aria-live="polite" role="status" className="text-sm text-muted-foreground">
        {pending ? "Réinitialisation…" : notice}
      </p>
    </div>
  );
}
