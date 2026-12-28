"use client";

import { Dialog, DialogActions, DialogContent, DialogHeader } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { operationalFieldClass } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { useRouter } from "next/navigation";
import { useRef, useState, useTransition, type FormEvent } from "react";
import { currentSessionRevision } from "@/lib/auth/session-revision";
import { markDashboardDataChanged } from "@/lib/view-data/route-freshness";
import { cancelUnpaidMembership } from "../../deadlines/checkout-actions";
import { useCheckoutWorkspace } from "../../deadlines/checkout-workspace";

export function CancelUnpaidButton({ organizationId, membershipId }: { organizationId: string; membershipId: string }) {
  const router = useRouter();
  const workspace = useCheckoutWorkspace();
  const [open, setOpen] = useState(false);
  const [reason, setReason] = useState("");
  const [attempt, setAttempt] = useState<string | null>(null);
  const [notice, setNotice] = useState("");
  const [done, setDone] = useState(false);
  const [pending, startTransition] = useTransition();
  const [key] = useState(() => crypto.randomUUID());
  const stale = useRef(false);
  if (!workspace?.canCancelUnpaid) return null;

  function close() {
    setOpen(false);
    setDone(false);
    setNotice("");
    setReason("");
    if (!stale.current) return;
    stale.current = false;
    router.refresh();
  }

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (pending || done) return;
    const trimmed = (attempt ?? reason).trim();
    if (!trimmed) { setNotice("Indiquez le motif de l’annulation."); return; }
    if (trimmed.length > 500) { setNotice("Le motif est limité à 500 caractères."); return; }
    setNotice("");
    startTransition(async () => {
      try {
        const result = await cancelUnpaidMembership(organizationId, key, membershipId, trimmed);
        stale.current = true;
        if (!result.ok) {
          if (result.uncertain) {
            setAttempt(trimmed);
            setNotice("Réponse indisponible. Réessayez avec le même motif pour vérifier le résultat.");
            return;
          }
          setAttempt(null);
          setNotice(result.message);
          return;
        }
        setDone(true);
        setNotice("Abonnement non payé annulé.");
        markDashboardDataChanged({ sessionRevision: currentSessionRevision(), organizationId });
      } catch {
        setAttempt(trimmed);
        setNotice("Réponse indisponible. Réessayez avec le même motif pour vérifier le résultat.");
      }
    });
  }

  return <>
    <Button type="button" size="operational" variant="outline" onClick={() => setOpen(true)}>Annuler cet abonnement non payé</Button>
    <Dialog open={open} onOpenChange={next => { if (!next && !pending && !attempt) close(); }}>
      <DialogContent lang="fr-MA" className="sm:max-w-md">
        <DialogHeader
          closeLabel={null}
          description="L’abonnement et ses montants non payés seront annulés. Les dates pourront être utilisées de nouveau."
          title="Annuler l’abonnement non payé"
        />
        <form onSubmit={submit} className="mt-2 space-y-4">
          <label className="block space-y-1.5 text-sm font-medium">
            <span className="block">Motif de l’annulation</span>
            <Input className={operationalFieldClass} name="reason" required maxLength={500} readOnly={pending || done || attempt !== null}
              value={attempt ?? reason} onChange={event => setReason(event.target.value)} />
          </label>
          <p className="text-sm empty:sr-only" role="status" aria-live="polite">{pending ? "Annulation…" : notice}</p>
          <DialogActions>
            <Button type="button" variant="outline" disabled={pending || attempt !== null} onClick={close}>
              {done ? "Fermer" : "Annuler"}
            </Button>
            {!done && <Button type="submit" disabled={pending}>{attempt !== null ? "Vérifier l’annulation" : "Confirmer l’annulation"}</Button>}
          </DialogActions>
        </form>
      </DialogContent>
    </Dialog>
  </>;
}
