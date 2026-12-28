"use client";

import { useRouter } from "next/navigation";
import { useEffect, useRef, useState, useTransition, type FormEvent } from "react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogActions, DialogContent, DialogHeader } from "@/components/ui/dialog";
import { currentSessionRevision } from "@/lib/auth/session-revision";
import { markDashboardDataChanged } from "@/lib/view-data/route-freshness";
import { moveMemberAction } from "../actions";
import { MOVE_UNCERTAIN_MESSAGE, moveNotice, nextMoveAttempt, type MemberMoveResult, type MoveAttempt } from "../member-move";
import { MoveMemberFields } from "./move-member-fields";

export interface MoveTarget {
  organizationId: string;
  memberId: string;
  name: string;
  fromSiteId: string;
  fromSiteName: string;
  sites: Array<{ id: string; name: string }>;
}

export default function MoveMemberDialog({ target, onClose, onCloseAutoFocus, onMoved }: {
  target: MoveTarget;
  onClose: () => void;
  onCloseAutoFocus: (event: Event) => void;
  onMoved: (message: string) => void;
}) {
  const router = useRouter();
  const [toSiteId, setToSiteId] = useState(target.sites.length === 1 ? target.sites[0].id : "");
  const [reason, setReason] = useState("");
  const [notice, setNotice] = useState("");
  const [uncertain, setUncertain] = useState(false);
  const [pending, startTransition] = useTransition();
  const attempt = useRef<MoveAttempt | null>(null);
  const inFlight = useRef(false);
  const stale = useRef(false);
  const alert = useRef<HTMLParagraphElement>(null);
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
    if (inFlight.current || !toSiteId) return;
    inFlight.current = true;
    const current = nextMoveAttempt(attempt.current, { fromSiteId: target.fromSiteId, toSiteId, reason: reason.trim() }, () => crypto.randomUUID());
    attempt.current = current;
    setNotice("");
    startTransition(async () => {
      let result: MemberMoveResult;
      try {
        result = await moveMemberAction(target.organizationId, target.memberId, current.key, current.move);
      } catch {
        result = { ok: false, message: MOVE_UNCERTAIN_MESSAGE, outcomeUnknown: true };
      }
      inFlight.current = false;
      if (!result.ok) {
        stale.current = true;
        setNotice(moveNotice(result, current));
        if (result.outcomeUnknown) {
          attempt.current = { ...current, uncertain: true };
          setUncertain(true);
        }
        return;
      }
      const { siteId } = result;
      const site = [...target.sites, { id: target.fromSiteId, name: target.fromSiteName }]
        .find((item) => item.id.toLowerCase() === siteId.toLowerCase());
      markDashboardDataChanged({ sessionRevision: currentSessionRevision(), organizationId: target.organizationId });
      onMoved(`${target.name} est maintenant à ${site?.name ?? "un autre site"}.`);
      onClose();
    });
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
        <DialogHeader closeLabel={null} description={target.name} title="Changer de site" />
        <form aria-busy={pending} className="mt-2 space-y-4" onSubmit={submit}>
          <MoveMemberFields
            disabled={pending || uncertain}
            fromSiteName={target.fromSiteName}
            onReason={setReason}
            onSite={setToSiteId}
            reason={reason}
            sites={target.sites}
            toSiteId={toSiteId}
          />
          <p className="text-sm text-danger-foreground outline-none empty:sr-only" ref={alert} role="alert" tabIndex={-1}>{notice}</p>
          <DialogActions>
            <Button disabled={pending} onClick={close} size="operational" type="button" variant="outline">{uncertain ? "Fermer" : "Annuler"}</Button>
            <Button disabled={pending} size="operational" type="submit">
              {pending ? "Enregistrement…" : uncertain ? "Réessayer" : "Changer de site"}
            </Button>
          </DialogActions>
        </form>
      </DialogContent>
    </Dialog>
  );
}
