"use client";

import Link from "next/link";
import { useEffect, useRef, useState, useTransition } from "react";
import { AlertTriangle, CheckCircle2, Users } from "lucide-react";

import { Button } from "@/components/ui/button";
import { Dialog, DialogActions, DialogContent, DialogHeader } from "@/components/ui/dialog";
import { currentSessionRevision } from "@/lib/auth/session-revision";
import { formatMad, formatSiteDate } from "@/lib/format";
import { markDashboardDataChanged } from "@/lib/view-data/route-freshness";
import { subscriptionHref } from "../../subscription/contracts";
import { memberFullName } from "../contracts";
import {
  archiveMembersBatchAction,
  loadMemberLimitCandidatesAction,
  notifyOwnerLimitReachedAction,
} from "../actions";
import type { MemberLimitCandidate, MemberLimitCandidatesData } from "../member-limit";

interface MemberLimitDialogProps {
  open: boolean;
  organizationId: string;
  siteId?: string;
  isOwner: boolean;
  onClose: () => void;
  onPlacesFreed?: (summary: { archivedCount: number; membersUsed: number; memberLimit: number | null }) => void;
}

function CandidateRow({
  candidate,
  checked,
  disabled,
  onToggle,
}: {
  candidate: MemberLimitCandidate;
  checked: boolean;
  disabled: boolean;
  onToggle: (id: string) => void;
}) {
  const inputId = `limit-candidate-${candidate.id}`;
  return (
    <li className="rounded-xl border border-border bg-card">
      <label
        htmlFor={inputId}
        className="flex min-h-11 cursor-pointer items-start gap-3 px-3.5 py-3 text-sm"
      >
        <input
          id={inputId}
          type="checkbox"
          aria-label={`Sélectionner ${memberFullName(candidate)}`}
          checked={checked}
          disabled={disabled}
          onChange={() => onToggle(candidate.id)}
          className="mt-0.5 size-5 shrink-0 rounded border-border accent-primary focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2"
        />
        <span className="flex min-w-0 flex-1 flex-col gap-0.5">
          <span className="flex flex-wrap items-center gap-x-2 gap-y-0.5 font-medium text-foreground">
            <span className="truncate">{memberFullName(candidate)}</span>
            <span className="text-xs font-normal text-muted-foreground tabular-nums">#{candidate.memberCode}</span>
            <span className="text-xs font-normal text-muted-foreground">· {candidate.siteName}</span>
          </span>
          <span className="flex flex-wrap items-center gap-x-3 gap-y-0.5 text-xs text-muted-foreground">
            <span>
              {candidate.lastPaymentDate
                ? `Dernier paiement : ${formatSiteDate(candidate.lastPaymentDate)}`
                : "Aucun paiement enregistré"}
            </span>
            {candidate.dueAmountMinor ? (
              <span className="font-medium text-amber-700 dark:text-amber-300">
                Impayé : {formatMad(candidate.dueAmountMinor)}
              </span>
            ) : null}
          </span>
        </span>
      </label>
    </li>
  );
}

function OwnerLimitBody({
  organizationId,
  onClose,
  onPlacesFreed,
}: {
  organizationId: string;
  onClose: () => void;
  onPlacesFreed?: (summary: { archivedCount: number; membersUsed: number; memberLimit: number | null }) => void;
}) {
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [data, setData] = useState<MemberLimitCandidatesData | null>(null);
  const [selected, setSelected] = useState<Set<string>>(() => new Set());
  const [actionError, setActionError] = useState<string | null>(null);
  const [archivedSummary, setArchivedSummary] = useState<{
    archivedCount: number;
    membersUsed: number;
    memberLimit: number | null;
  } | null>(null);
  const [pending, startTransition] = useTransition();
  const batchKey = useRef<string>(crypto.randomUUID());

  const [reloadCount, setReloadCount] = useState(0);

  useEffect(() => {
    let cancelled = false;
    void loadMemberLimitCandidatesAction(organizationId).then((result) => {
      if (cancelled) return;
      if (!result.ok) {
        setLoadError(result.message);
        setLoading(false);
        return;
      }
      setData(result.data);
      setSelected(new Set());
      setLoading(false);
    });
    return () => { cancelled = true; };
  }, [organizationId, reloadCount]);

  function retryLoad() {
    setLoading(true);
    setLoadError(null);
    setReloadCount((count) => count + 1);
  }

  function toggle(id: string) {
    setActionError(null);
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }

  function handleArchiveSelected() {
    if (pending || selected.size === 0) return;
    setActionError(null);
    const ids = Array.from(selected);
    const key = batchKey.current;
    startTransition(async () => {
      const result = await archiveMembersBatchAction(organizationId, key, ids);
      if (!result.ok) {
        setActionError(result.message);
        return;
      }
      batchKey.current = crypto.randomUUID();
      markDashboardDataChanged({ sessionRevision: currentSessionRevision(), organizationId });
      setArchivedSummary(result);
      setSelected(new Set());
      setData((current) =>
        current
          ? {
              ...current,
              membersUsed: result.membersUsed,
              memberLimit: result.memberLimit,
              candidates: current.candidates.filter((c) => !ids.includes(c.id)),
            }
          : current,
      );
      onPlacesFreed?.(result);
    });
  }

  const placesFree =
    archivedSummary && archivedSummary.memberLimit !== null
      ? Math.max(0, archivedSummary.memberLimit - archivedSummary.membersUsed)
      : null;

  return (
    <div className="mt-2 flex flex-col gap-4">
      {data ? (
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-amber-500/35 bg-amber-500/10 px-3.5 py-2.5 text-sm">
          <span className="flex items-center gap-2 font-medium text-foreground">
            <Users aria-hidden="true" className="size-4 shrink-0 text-amber-700 dark:text-amber-300" />
            {data.planName ? `Formule ${data.planName}` : "Utilisation des membres"}
          </span>
          <span className="font-semibold tabular-nums">
            {data.membersUsed}
            {data.memberLimit !== null ? ` / ${data.memberLimit}` : ""} membres
          </span>
        </div>
      ) : null}

      {archivedSummary ? (
        <div
          role="status"
          aria-live="polite"
          className="flex items-start gap-2.5 rounded-xl border border-emerald-500/35 bg-emerald-500/10 px-3.5 py-3 text-sm text-foreground"
        >
          <CheckCircle2 aria-hidden="true" className="mt-0.5 size-4 shrink-0 text-emerald-700 dark:text-emerald-300" />
          <div className="flex flex-col gap-1">
            <p className="font-medium">
              {archivedSummary.archivedCount === 1
                ? "1 membre archivé."
                : `${archivedSummary.archivedCount} membres archivés.`}
              {placesFree !== null && placesFree > 0
                ? placesFree === 1
                  ? " 1 place est maintenant libre."
                  : ` ${placesFree} places sont maintenant libres.`
                : null}
            </p>
            <p className="text-muted-foreground">
              Vos informations saisies sont toujours là. Fermez cette fenêtre pour reprendre l’enregistrement.
            </p>
          </div>
        </div>
      ) : null}

      {loading ? (
        <p role="status" className="rounded-xl border border-border bg-muted/40 px-4 py-6 text-center text-sm text-muted-foreground">
          Chargement des membres impayés…
        </p>
      ) : loadError ? (
        <div role="alert" className="flex flex-col gap-3 rounded-xl border border-danger-border bg-danger/40 px-4 py-3 text-sm text-danger-foreground">
          <p>{loadError}</p>
          <div>
            <Button type="button" size="operational" variant="outline" onClick={retryLoad}>
              Réessayer
            </Button>
          </div>
        </div>
      ) : data && data.candidates.length === 0 ? (
        <div className="rounded-xl border border-border bg-muted/40 px-4 py-4 text-sm text-muted-foreground">
          Aucun membre impayé à archiver pour le moment. Contactez l’équipe GymTrack pour augmenter la limite de votre formule.
        </div>
      ) : data ? (
        <div className="flex flex-col gap-2">
          <p className="text-sm text-muted-foreground">
            Sélectionnez des membres impayés à archiver pour libérer des places, ou contactez GymTrack pour passer à une formule supérieure.
          </p>
          <ul
            aria-label="Membres impayés pouvant être archivés"
            className="max-h-64 space-y-2 overflow-y-auto pr-0.5"
          >
            {data.candidates.map((candidate) => (
              <CandidateRow
                key={candidate.id}
                candidate={candidate}
                checked={selected.has(candidate.id)}
                disabled={pending}
                onToggle={toggle}
              />
            ))}
          </ul>
        </div>
      ) : null}

      {actionError ? (
        <p role="alert" className="text-sm text-danger-foreground">
          {actionError}
        </p>
      ) : null}

      <div className="rounded-xl border border-border bg-muted/30 px-3.5 py-2.5 text-xs text-muted-foreground">
        Besoin de plus de places ?{" "}
        <Link
          href={subscriptionHref(organizationId)}
          prefetch={false}
          className="font-semibold text-primary underline underline-offset-2"
        >
          Voir mon abonnement et contacter GymTrack
        </Link>
      </div>

      <DialogActions>
        <Button type="button" size="operational" variant="outline" disabled={pending} onClick={onClose}>
          {archivedSummary && placesFree !== null && placesFree > 0 ? "Reprendre l’enregistrement" : "Fermer"}
        </Button>
        {data && data.candidates.length > 0 ? (
          <Button
            type="button"
            size="operational"
            disabled={pending || selected.size === 0}
            onClick={handleArchiveSelected}
          >
            {pending
              ? "Archivage…"
              : selected.size > 0
                ? `Archiver la sélection (${selected.size})`
                : "Archiver la sélection"}
          </Button>
        ) : null}
      </DialogActions>
    </div>
  );
}

function StaffLimitBody({
  organizationId,
  siteId,
  onClose,
}: {
  organizationId: string;
  siteId?: string;
  onClose: () => void;
}) {
  const [status, setStatus] = useState<"idle" | "notified" | "already_notified">("idle");
  const [error, setError] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();

  function handleNotify() {
    if (pending || !siteId) return;
    setError(null);
    startTransition(async () => {
      const result = await notifyOwnerLimitReachedAction(organizationId, siteId);
      if (!result.ok) {
        setError(result.message);
        return;
      }
      setStatus(result.status);
    });
  }

  return (
    <div className="mt-2 flex flex-col gap-4">
      <div className="flex items-start gap-3 rounded-xl border border-amber-500/35 bg-amber-500/10 px-4 py-3 text-sm text-foreground">
        <AlertTriangle aria-hidden="true" className="mt-0.5 size-4 shrink-0 text-amber-700 dark:text-amber-300" />
        <p>
          La salle a atteint sa limite de membres. Demandez au propriétaire de libérer des places ou de changer de formule.
          Vos informations saisies sont conservées dans le formulaire.
        </p>
      </div>

      {status !== "idle" ? (
        <p
          role="status"
          aria-live="polite"
          className="rounded-xl border border-emerald-500/35 bg-emerald-500/10 px-4 py-3 text-sm text-foreground"
        >
          {status === "notified"
            ? "Le propriétaire a été prévenu. Dès qu’il aura libéré des places, vous pourrez renvoyer ce formulaire."
            : "Le propriétaire a déjà été prévenu aujourd’hui. Dès qu’il aura libéré des places, vous pourrez renvoyer ce formulaire."}
        </p>
      ) : null}

      {error ? (
        <p role="alert" className="text-sm text-danger-foreground">
          {error}
        </p>
      ) : null}

      <DialogActions>
        <Button type="button" size="operational" variant="outline" disabled={pending} onClick={onClose}>
          Fermer
        </Button>
        {siteId && status === "idle" ? (
          <Button type="button" size="operational" disabled={pending} onClick={handleNotify}>
            {pending ? "Envoi…" : "Prévenir le propriétaire"}
          </Button>
        ) : null}
      </DialogActions>
    </div>
  );
}

export function MemberLimitDialog({
  open,
  organizationId,
  siteId,
  isOwner,
  onClose,
  onPlacesFreed,
}: MemberLimitDialogProps) {
  if (!open) return null;

  return (
    <Dialog open onOpenChange={(next) => { if (!next) onClose(); }}>
      <DialogContent
        className="sm:max-w-lg"
        lang="fr-MA"
        onOpenAutoFocus={(event) => {
          event.preventDefault();
          if (event.target instanceof HTMLElement) event.target.querySelector("h2")?.focus();
        }}
        onPointerDownOutside={(event) => event.preventDefault()}
      >
        <DialogHeader
          closeLabel="Fermer la fenêtre de limite atteinte"
          title="Limite atteinte"
          description={
            isOwner
              ? "Votre salle a atteint le nombre maximal de membres de sa formule."
              : "L’enregistrement ne peut pas être finalisé pour le moment."
          }
        />
        {isOwner ? (
          <OwnerLimitBody
            organizationId={organizationId}
            onClose={onClose}
            onPlacesFreed={onPlacesFreed}
          />
        ) : (
          <StaffLimitBody
            organizationId={organizationId}
            siteId={siteId}
            onClose={onClose}
          />
        )}
      </DialogContent>
    </Dialog>
  );
}
