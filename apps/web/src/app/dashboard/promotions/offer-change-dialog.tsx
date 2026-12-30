"use client";

import { useState } from "react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogActions, DialogContent, DialogHeader } from "@/components/ui/dialog";
import { currentSessionRevision } from "@/lib/auth/session-revision";
import type { OfferChange, OfferOutcome } from "./contracts";

const copy: Record<OfferChange, { title: string; description: string; confirm: string }> = {
  start: {
    title: "Démarrer cette offre ?",
    description: "commence aujourd’hui.",
    confirm: "Démarrer",
  },
  stop: {
    title: "Arrêter cette offre ?",
    description: "s’arrête tout de suite. Elle ne pourra pas redémarrer, mais vous pourrez la copier.",
    confirm: "Arrêter",
  },
  delete: {
    title: "Supprimer cette offre ?",
    description: "sera effacée de la liste.",
    confirm: "Supprimer",
  },
};

export function OfferChangeDialog({ change, name, onClose, onCloseAutoFocus, onDone, onStale, run }: {
  change: OfferChange;
  name: string;
  onClose: () => void;
  onCloseAutoFocus: (event: Event) => void;
  onDone: () => void;
  onStale: () => void;
  run: () => Promise<OfferOutcome>;
}) {
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState("");
  const { title, description, confirm } = copy[change];

  async function submit() {
    if (busy) return;
    const revision = currentSessionRevision();
    setProblem("");
    setBusy(true);
    const result = await run().catch(() => ({
      ok: false as const, refresh: true, message: "Nous n’avons pas pu confirmer ce changement. Vérifiez la liste des offres.",
    }));
    if (currentSessionRevision() !== revision) return;
    setBusy(false);
    if (result.ok) {
      onDone();
      return;
    }
    setProblem(result.message);
    if (result.refresh) onStale();
  }

  return (
    <Dialog open onOpenChange={(open) => { if (!open && !busy) onClose(); }}>
      <DialogContent lang="fr-MA" onCloseAutoFocus={onCloseAutoFocus} onPointerDownOutside={(event) => event.preventDefault()}>
        <DialogHeader closeDisabled={busy} description={`« ${name} » ${description}`} title={title} />
        {problem ? <p className="mt-2 text-sm text-danger-foreground" role="alert">{problem}</p> : null}
        <div className="mt-5">
          <DialogActions>
            <Button disabled={busy} onClick={onClose} size="operational" type="button" variant="outline">Annuler</Button>
            <Button aria-disabled={busy || undefined} className="aria-disabled:opacity-50" onClick={submit} size="operational" type="button">
              {busy ? "Enregistrement…" : confirm}
            </Button>
          </DialogActions>
        </div>
      </DialogContent>
    </Dialog>
  );
}
