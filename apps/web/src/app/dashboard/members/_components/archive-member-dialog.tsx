"use client";

import { useRouter } from "next/navigation";
import { useEffect, useRef, useState, useTransition, type FormEvent } from "react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogActions, DialogContent, DialogHeader } from "@/components/ui/dialog";
import { currentSessionRevision } from "@/lib/auth/session-revision";
import { formatMad, formatSiteDate } from "@/lib/format";
import { markDashboardDataChanged } from "@/lib/view-data/route-freshness";
import { setMemberArchivedAction } from "../actions";
import { ARCHIVE_UNCERTAIN_MESSAGE, type MemberArchiveResult } from "../member-archive";
import { moveNotice } from "../member-move";
import { MemberLimitDialog } from "./member-limit-dialog";

export interface ArchiveTarget {
  organizationId: string;
  memberId: string;
  siteId?: string;
  isOwner?: boolean;
  name: string;
  archived: boolean;
  runningUntil: string | null;
  dueAmountMinor: string | null;
}

function Consequences({ target, running }: { target: ArchiveTarget; running: boolean }) {
  if (target.archived) {
    return <p className="text-sm">
      La fiche revient avec le même code, les mêmes paiements et le même historique. Aucun abonnement, paiement ou montant à payer n’est créé.
    </p>;
  }
  return <>
    {running ? (
      <p className="rounded-xl border border-warning-border bg-warning px-4 py-3 text-sm text-warning-foreground" id="archive-running-membership">
        <strong className="font-medium">
          {target.runningUntil ? `Abonnement en cours jusqu’au ${formatSiteDate(target.runningUntil)}.` : "Un abonnement est encore en cours."}
        </strong>{" "}
        L’archivage ne l’annule pas et ne le prolonge pas.
      </p>
    ) : null}
    <ul className="list-disc space-y-1 pl-5 text-sm">
      <li>Le membre quitte la liste, la recherche, les échéances et les rappels.</li>
      <li>Sa fiche, son code, ses paiements et son historique sont gardés.</li>
      {target.dueAmountMinor ? (
        <li>Le montant non payé de {formatMad(target.dueAmountMinor)} reste sur sa fiche et quitte la liste à encaisser.</li>
      ) : null}
      <li>Vous pouvez le réactiver à tout moment.</li>
    </ul>
  </>;
}

export default function ArchiveMemberDialog({ target, onClose, onCloseAutoFocus, onSaved }: {
  target: ArchiveTarget;
  onClose: () => void;
  onCloseAutoFocus: (event: Event) => void;
  onSaved: (message: string) => void;
}) {
  const router = useRouter();
  const [key, setKey] = useState(() => crypto.randomUUID());
  const [limitDialogOpen, setLimitDialogOpen] = useState(false);
  const [running, setRunning] = useState(target.runningUntil !== null);
  const [notice, setNotice] = useState("");
  const [uncertain, setUncertain] = useState(false);
  const [pending, startTransition] = useTransition();
  const inFlight = useRef(false);
  const stale = useRef(false);
  const alert = useRef<HTMLParagraphElement>(null);
  const verb = target.archived ? "Réactiver" : "Archiver";
  useEffect(() => {
    if (notice) alert.current?.focus();
  }, [notice]);

  function close() {
    onClose();
    if (stale.current) router.refresh();
  }

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    event.stopPropagation();
    if (inFlight.current) return;
    inFlight.current = true;
    setNotice("");
    startTransition(async () => {
      let result: MemberArchiveResult;
      try {
        result = await setMemberArchivedAction(target.organizationId, target.memberId, key,
          target.archived ? { archived: false } : { archived: true, confirmsRunningMembership: running });
      } catch {
        result = { ok: false, message: ARCHIVE_UNCERTAIN_MESSAGE, outcomeUnknown: true };
      }
      inFlight.current = false;
      if (!result.ok) {
        stale.current = true;
        if (result.limitReached) {
          setKey(crypto.randomUUID());
          setLimitDialogOpen(true);
          return;
        }
        setNotice(moveNotice(result, { uncertain }));
        if (result.outcomeUnknown) setUncertain(true);
        if (result.stillRunning) setRunning(true);
        return;
      }
      markDashboardDataChanged({ sessionRevision: currentSessionRevision(), organizationId: target.organizationId });
      onSaved(result.archived ? `La fiche de ${target.name} est archivée.` : `La fiche de ${target.name} est de nouveau active dans les listes.`);
      onClose();
    });
  }

  if (limitDialogOpen) {
    return (
      <MemberLimitDialog
        open
        organizationId={target.organizationId}
        siteId={target.siteId}
        isOwner={target.isOwner === true}
        onClose={() => {
          setLimitDialogOpen(false);
          if (stale.current) router.refresh();
        }}
      />
    );
  }

  return (
    <Dialog open onOpenChange={(open) => { if (!open && !pending) close(); }}>
      <DialogContent
        className="sm:max-w-md"
        lang="fr-MA"
        onCloseAutoFocus={onCloseAutoFocus}
        onOpenAutoFocus={(event) => {
          event.preventDefault();
          if (event.target instanceof HTMLElement) event.target.querySelector("h2")?.focus();
        }}
        onPointerDownOutside={(event) => event.preventDefault()}
      >
        <DialogHeader closeLabel={null} description={target.name} title={`${verb} ce membre ?`} />
        <form aria-busy={pending} className="mt-2 space-y-4" onSubmit={submit}>
          <Consequences running={running} target={target} />
          <p className="text-sm text-danger-foreground outline-none empty:sr-only" ref={alert} role="alert" tabIndex={-1}>{notice}</p>
          <DialogActions>
            <Button disabled={pending} onClick={close} size="operational" type="button" variant="outline">{uncertain ? "Fermer" : "Annuler"}</Button>
            <Button disabled={pending} size="operational" type="submit">
              {pending ? "Enregistrement…" : uncertain ? "Réessayer" : running && !target.archived ? "Archiver quand même" : verb}
            </Button>
          </DialogActions>
        </form>
      </DialogContent>
    </Dialog>
  );
}
