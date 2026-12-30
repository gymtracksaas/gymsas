"use client";

import { Dialog, DialogActions, DialogContent, DialogHeader } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { operationalFieldClass } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { validCalendarDate } from "@/lib/api/timestamp";
import { formatSiteDate } from "@/lib/format";
import { currentSessionRevision } from "@/lib/auth/session-revision";
import { markDashboardDataChanged } from "@/lib/view-data/route-freshness";
import { useRouter } from "next/navigation";
import { useRef, useState, useTransition, type FormEvent } from "react";
import { correctImportedCoverage } from "../../deadlines/checkout-actions";
import { useCheckoutWorkspace } from "../../deadlines/checkout-workspace";

export function CorrectImportButton({ organizationId, membershipId, expectedEndDate }: {
  organizationId: string;
  membershipId: string;
  expectedEndDate: string;
}) {
  const router = useRouter();
  const workspace = useCheckoutWorkspace();
  const [open, setOpen] = useState(false);
  const [endDate, setEndDate] = useState("");
  const [reason, setReason] = useState("");
  const [attempt, setAttempt] = useState<{ endDate: string; reason: string } | null>(null);
  const [notice, setNotice] = useState("");
  const [done, setDone] = useState(false);
  const [pending, startTransition] = useTransition();
  const [key, setKey] = useState(() => crypto.randomUUID());
  const stale = useRef(false);
  if (!workspace?.canCorrectImport) return null;

  function close() {
    if (done) setKey(crypto.randomUUID());
    setOpen(false);
    setDone(false);
    setNotice("");
    setEndDate("");
    setReason("");
    setAttempt(null);
    if (!stale.current) return;
    stale.current = false;
    router.refresh();
  }

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (pending || done) return;
    const chosenEndDate = (attempt?.endDate ?? endDate).trim();
    const trimmed = (attempt?.reason ?? reason).trim();
    if (!validCalendarDate(chosenEndDate)) { setNotice("Choisissez une date valide."); return; }
    if (!attempt && chosenEndDate === expectedEndDate) { setNotice("Choisissez une date différente de la date actuelle."); return; }
    if (!trimmed) { setNotice("Indiquez le motif de la correction."); return; }
    if (trimmed.length > 500) { setNotice("Le motif est limité à 500 caractères."); return; }
    setNotice("");
    startTransition(async () => {
      try {
        const result = await correctImportedCoverage(organizationId, key, membershipId, expectedEndDate, chosenEndDate, trimmed);
        stale.current = true;
        if (!result.ok) {
          if (result.uncertain) {
            setAttempt({ endDate: chosenEndDate, reason: trimmed });
            setNotice("Réponse indisponible. Réessayez avec la même date et le même motif pour vérifier le résultat.");
            return;
          }
          setAttempt(null);
          setNotice(result.message);
          return;
        }
        setDone(true);
        setNotice("Date reprise corrigée.");
        markDashboardDataChanged({ sessionRevision: currentSessionRevision(), organizationId });
      } catch {
        setAttempt({ endDate: chosenEndDate, reason: trimmed });
        setNotice("Réponse indisponible. Réessayez avec la même date et le même motif pour vérifier le résultat.");
      }
    });
  }

  const locked = pending || done || attempt !== null;
  return <>
    <Button type="button" size="operational" variant="outline" onClick={() => setOpen(true)}>Corriger la date reprise</Button>
    <Dialog open={open} onOpenChange={next => { if (!next && !pending && !attempt) close(); }}>
      <DialogContent lang="fr-MA" className="sm:max-w-md">
        <DialogHeader
          closeLabel={null}
          description="La correction garde le même abonnement et ne crée aucun paiement."
          title="Corriger la date reprise"
        />
        <form aria-busy={pending} onSubmit={submit} className="mt-2 space-y-4">
          <p className="text-sm text-muted-foreground">
            Date actuelle : <strong className="font-medium text-foreground tabular-nums">{formatSiteDate(expectedEndDate)}</strong>
          </p>
          <label className="block space-y-1.5 text-sm font-medium">
            <span className="block">Nouvelle date de fin</span>
            <Input className={operationalFieldClass} type="date" name="endDate" required disabled={locked}
              value={attempt?.endDate ?? endDate} onChange={event => setEndDate(event.target.value)} />
          </label>
          <label className="block space-y-1.5 text-sm font-medium">
            <span className="block">Motif de la correction</span>
            <Input className={operationalFieldClass} name="reason" required maxLength={500} readOnly={locked}
              value={attempt?.reason ?? reason} onChange={event => setReason(event.target.value)} />
          </label>
          <p className="text-sm empty:sr-only" role="status" aria-live="polite">{pending ? "Enregistrement…" : notice}</p>
          <DialogActions>
            <Button type="button" variant="outline" disabled={pending || attempt !== null} onClick={close}>
              {done ? "Fermer" : "Annuler"}
            </Button>
            {!done && <Button type="submit" disabled={pending}>{attempt !== null ? "Vérifier la correction" : "Confirmer la correction"}</Button>}
          </DialogActions>
        </form>
      </DialogContent>
    </Dialog>
  </>;
}
