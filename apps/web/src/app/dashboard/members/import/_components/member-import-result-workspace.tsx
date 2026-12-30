"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { AlertCircle, ArrowLeft, Download, Play, RefreshCw } from "lucide-react";

import { SECONDARY_ACTION_CLASS } from "@/components/actions";
import { StatusMessage, StatusPill } from "@/components/status";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { formatSiteDateTime, MOROCCO_TIME_ZONE } from "@/lib/format";
import {
  importDraftErrorCode,
  importDraftErrorMessage,
  MEMBER_IMPORT_UNDO_REASON_LABELS,
  validateMemberImportResult,
  validateMemberImportUndoPreview,
  type MemberImportResult,
  type MemberImportUndo,
  type MemberImportUndoMember,
  type MemberImportUndoPreview,
} from "../contracts";

const NO_UNDO: MemberImportUndo = { state: "none", availableUntil: null, removed: 0, kept: 0 };

interface SiteOption {
  id: string;
  name: string;
  timezone: string;
}

type PreviewOutcome =
  | { ok: true; preview: MemberImportUndoPreview }
  | { ok: false; code: string | undefined };

function plural(count: number, singular: string, pluralValue = `${singular}s`): string {
  return count > 1 ? pluralValue : singular;
}

function blockedMessage(result: MemberImportResult): string | null {
  switch (result.blockedReason) {
    case "ORGANIZATION_NOT_ACTIVE":
      return "Cette salle n’est pas active. Aucun membre ne peut être ajouté pour le moment. Après sa réactivation, cliquez sur Actualiser avant de reprendre avec Continuer.";
    case "MEMBER_LIMIT_REACHED":
      return "La limite de membres de la salle est atteinte. Libérez des places ou changez de formule, puis cliquez sur Actualiser avant de reprendre avec Continuer.";
    case "IMPORT_EXPIRED":
      return "Cet import a expiré 7 jours après sa confirmation. Les lignes en attente ont été supprimées ; les nombres restent affichés.";
    default:
      return null;
  }
}

function UndoMemberList({
  members,
  timezone,
  onMore,
  more,
  loading,
  error,
  emptyText,
}: {
  members: readonly MemberImportUndoMember[];
  timezone: string;
  onMore?: () => void;
  more?: boolean;
  loading?: boolean;
  error?: string | null;
  emptyText: string;
}) {
  return (
    <div className="grid min-w-0 gap-2">
      {members.length === 0 ? (
        <p className="text-sm text-muted-foreground">{loading ? "Chargement…" : error ? "" : emptyText}</p>
      ) : (
        <ul className="grid min-w-0 gap-2">
          {members.map((member) => (
            <li
              key={`${member.memberCode}-${member.savedAt}`}
              className="min-w-0 border-b border-border pb-2 text-sm last:border-b-0 [overflow-wrap:anywhere]"
            >
              <p className="min-w-0">
                <span className="font-medium tabular-nums">{member.memberCode}</span>
                {" · "}
                <strong>{member.fullName}</strong>
              </p>
              <p className="text-xs text-muted-foreground">
                Enregistré le <span className="tabular-nums">{formatSiteDateTime(member.savedAt, timezone)}</span>
              </p>
              {member.reason ? (
                <p className="text-xs text-muted-foreground">
                  Conservé : {MEMBER_IMPORT_UNDO_REASON_LABELS[member.reason]}
                </p>
              ) : null}
            </li>
          ))}
        </ul>
      )}
      {error ? <p role="alert" className="text-sm text-danger-foreground">{error}</p> : null}
      {more && onMore ? (
        <Button
          className="min-h-11 self-start"
          disabled={loading}
          onClick={onMore}
          size="operational"
          type="button"
          variant="outline"
        >
          {loading ? "Chargement…" : "Afficher plus"}
        </Button>
      ) : null}
    </div>
  );
}

export function MemberImportResultWorkspace({
  organizationId,
  draftId,
  sites,
  initialResult,
  onBack,
}: {
  organizationId: string;
  draftId: string;
  sites: SiteOption[];
  initialResult: MemberImportResult | null;
  onBack: () => void;
}) {
  const [result, setResult] = useState<MemberImportResult | null>(initialResult);
  const [loading, setLoading] = useState(!initialResult);
  const [errorCode, setErrorCode] = useState<string | null>(null);
  const [busyAction, setBusyAction] = useState<"refresh" | "continue" | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const requestRef = useRef(0);
  const undoButtonRef = useRef<HTMLButtonElement | null>(null);
  const resumeButtonRef = useRef<HTMLButtonElement | null>(null);
  const undoHeadingRef = useRef<HTMLHeadingElement | null>(null);
  const previewRequestRef = useRef(0);

  const [previewOpen, setPreviewOpen] = useState(false);
  const [previewLoading, setPreviewLoading] = useState(false);
  const [previewError, setPreviewError] = useState<string | null>(null);
  const [previewSummary, setPreviewSummary] = useState<{
    state: MemberImportUndoPreview["state"];
    removable: number;
    kept: number;
  } | null>(null);
  const [keptMembers, setKeptMembers] = useState<MemberImportUndoMember[]>([]);
  const [keptMore, setKeptMore] = useState(false);
  const [keptLoading, setKeptLoading] = useState(false);
  const [keptError, setKeptError] = useState<string | null>(null);
  const [keptLoaded, setKeptLoaded] = useState(false);
  const [removedOpen, setRemovedOpen] = useState(false);
  const [removedMembers, setRemovedMembers] = useState<MemberImportUndoMember[]>([]);
  const [removedMore, setRemovedMore] = useState(false);
  const [removedLoading, setRemovedLoading] = useState(false);
  const [removedError, setRemovedError] = useState<string | null>(null);
  const [removedLoaded, setRemovedLoaded] = useState(false);
  const [undoBusy, setUndoBusy] = useState(false);
  const [undoError, setUndoError] = useState<string | null>(null);

  const undo = result?.undo ?? NO_UNDO;
  const undoState = undo.state;

  const loadResult = useCallback(async (signal?: AbortSignal) => {
    const requestId = ++requestRef.current;
    setLoading(true);
    setErrorCode(null);
    try {
      const response = await fetch(
        `/dashboard/members/import/drafts/${draftId}/result?organization=${encodeURIComponent(organizationId)}`,
        { cache: "no-store", signal },
      );
      const payload: unknown = await response.json().catch(() => null);
      if (requestId !== requestRef.current) return;
      if (!response.ok) {
        setResult(null);
        setErrorCode(importDraftErrorCode(payload) ?? "DRAFT_UNAVAILABLE");
        setLoading(false);
        return;
      }
      const parsed = validateMemberImportResult(payload);
      if (!parsed) {
        setResult(null);
        setErrorCode("MALFORMED_RESPONSE");
        setLoading(false);
        return;
      }
      setResult(parsed);
      setErrorCode(null);
      setLoading(false);
    } catch (error) {
      if (signal?.aborted || (error instanceof DOMException && error.name === "AbortError")) return;
      if (requestId !== requestRef.current) return;
      setErrorCode("NETWORK_FAILURE");
      setResult(null);
      setLoading(false);
    }
  }, [draftId, organizationId]);

  useEffect(() => {
    if (initialResult) return;
    const controller = new AbortController();
    const timer = setTimeout(() => {
      void loadResult(controller.signal);
    }, 0);
    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [initialResult, loadResult]);

  useEffect(() => {
    if (previewOpen) undoHeadingRef.current?.focus();
  }, [previewOpen]);

  useEffect(() => {
    if (!previewOpen) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || undoBusy) return;
      event.preventDefault();
      previewRequestRef.current += 1;
      setPreviewOpen(false);
      const trigger = undoState === "started" ? resumeButtonRef.current : undoButtonRef.current;
      trigger?.focus();
    };
    document.addEventListener("keydown", onKeyDown);
    return () => document.removeEventListener("keydown", onKeyDown);
  }, [previewOpen, undoBusy, undoState]);

  async function fetchPreviewPage(group: "kept" | "removable", after: number): Promise<PreviewOutcome> {
    try {
      const query = new URLSearchParams({
        organization: organizationId,
        group,
        after: String(after),
      });
      const response = await fetch(
        `/dashboard/members/import/drafts/${draftId}/undo-preview?${query.toString()}`,
        { cache: "no-store" },
      );
      const payload: unknown = await response.json().catch(() => null);
      if (!response.ok) return { ok: false, code: importDraftErrorCode(payload) };
      const parsed = validateMemberImportUndoPreview(payload);
      if (!parsed) return { ok: false, code: "MALFORMED_RESPONSE" };
      return { ok: true, preview: parsed };
    } catch {
      return { ok: false, code: undefined };
    }
  }

  async function loadInitialPreview() {
    const requestId = ++previewRequestRef.current;
    setPreviewLoading(true);
    setPreviewError(null);
    setPreviewSummary(null);
    setKeptMembers([]);
    setKeptMore(false);
    setKeptLoading(false);
    setKeptError(null);
    setKeptLoaded(false);
    setRemovedOpen(false);
    setRemovedMembers([]);
    setRemovedMore(false);
    setRemovedLoading(false);
    setRemovedLoaded(false);
    setRemovedError(null);
    const outcome = await fetchPreviewPage("kept", 0);
    if (requestId !== previewRequestRef.current) return;
    if (!outcome.ok) {
      setPreviewError(importDraftErrorMessage(outcome.code));
      setPreviewLoading(false);
      return;
    }
    setPreviewSummary({
      state: outcome.preview.state,
      removable: outcome.preview.removable,
      kept: outcome.preview.kept,
    });
    setKeptMembers(outcome.preview.members);
    setKeptMore(outcome.preview.hasMore);
    setKeptLoaded(true);
    setPreviewLoading(false);
  }

  function openUndoPanel() {
    setPreviewOpen(true);
    setUndoError(null);
    void loadInitialPreview();
  }

  function closeUndoPanel() {
    previewRequestRef.current += 1;
    setPreviewOpen(false);
    setKeptLoading(false);
    setRemovedLoading(false);
    const trigger = undoState === "started" ? resumeButtonRef.current : undoButtonRef.current;
    trigger?.focus();
  }

  async function loadKeptGroup() {
    const requestId = ++previewRequestRef.current;
    setKeptLoading(true);
    setKeptError(null);
    setKeptMembers([]);
    setKeptMore(false);
    setKeptLoaded(false);
    const outcome = await fetchPreviewPage("kept", 0);
    if (requestId !== previewRequestRef.current) return;
    setKeptLoading(false);
    if (!outcome.ok) {
      setKeptError(importDraftErrorMessage(outcome.code));
      return;
    }
    setPreviewSummary({
      state: outcome.preview.state,
      removable: outcome.preview.removable,
      kept: outcome.preview.kept,
    });
    setKeptMembers(outcome.preview.members);
    setKeptMore(outcome.preview.hasMore);
    setKeptLoaded(true);
  }

  async function loadMoreKept() {
    const last = keptMembers.at(-1);
    if (!last || keptLoading) return;
    const requestId = previewRequestRef.current;
    setKeptLoading(true);
    setKeptError(null);
    const outcome = await fetchPreviewPage("kept", last.memberCode);
    if (requestId !== previewRequestRef.current) return;
    setKeptLoading(false);
    if (!outcome.ok) {
      setKeptError(importDraftErrorMessage(outcome.code));
      return;
    }
    setPreviewSummary({
      state: outcome.preview.state,
      removable: outcome.preview.removable,
      kept: outcome.preview.kept,
    });
    setKeptMembers((current) => [...current, ...outcome.preview.members]);
    setKeptMore(outcome.preview.hasMore);
  }

  async function loadRemoved() {
    if (removedLoading) return;
    const last = removedMembers.at(-1);
    const after = removedLoaded && last ? last.memberCode : 0;
    const requestId = previewRequestRef.current;
    setRemovedLoading(true);
    setRemovedError(null);
    const outcome = await fetchPreviewPage("removable", after);
    if (requestId !== previewRequestRef.current) return;
    setRemovedLoading(false);
    if (!outcome.ok) {
      setRemovedError(importDraftErrorMessage(outcome.code));
      return;
    }
    setRemovedLoaded(true);
    setPreviewSummary({
      state: outcome.preview.state,
      removable: outcome.preview.removable,
      kept: outcome.preview.kept,
    });
    setRemovedMembers((current) => (removedLoaded && last ? [...current, ...outcome.preview.members] : outcome.preview.members));
    setRemovedMore(outcome.preview.hasMore);
  }

  function toggleRemoved() {
    const next = !removedOpen;
    setRemovedOpen(next);
    if (next && !removedLoaded) void loadRemoved();
  }

  async function refreshResult() {
    setBusyAction("refresh");
    setActionError(null);
    try {
      await loadResult();
    } finally {
      setBusyAction(null);
    }
  }

  async function continueImport() {
    setBusyAction("continue");
    setActionError(null);
    try {
      const response = await fetch(
        `/dashboard/members/import/drafts/${draftId}/continue?organization=${encodeURIComponent(organizationId)}`,
        { method: "POST" },
      );
      const payload: unknown = await response.json().catch(() => null);
      if (!response.ok) {
        setActionError(importDraftErrorMessage(importDraftErrorCode(payload)));
        return;
      }
      const parsed = validateMemberImportResult(payload);
      if (!parsed) {
        setActionError(importDraftErrorMessage(undefined));
        return;
      }
      setResult(parsed);
    } catch {
      setActionError(importDraftErrorMessage(undefined));
    } finally {
      setBusyAction(null);
    }
  }

  async function submitUndo() {
    if (undoBusy) return;
    setUndoBusy(true);
    setUndoError(null);
    setActionError(null);
    let uncertain = false;
    try {
      const response = await fetch(
        `/dashboard/members/import/drafts/${draftId}/undo?organization=${encodeURIComponent(organizationId)}`,
        { method: "POST" },
      );
      const payload: unknown = await response.json().catch(() => null);
      const code = importDraftErrorCode(payload);
      if (!response.ok) {
        if (response.status === 502 || response.status === 503 || response.status === 504
          || code === "SERVICE_UNAVAILABLE") {
          uncertain = true;
        } else {
          setUndoError(importDraftErrorMessage(code));
          return;
        }
      } else {
        const parsed = validateMemberImportResult(payload);
        if (!parsed) {
          uncertain = true;
        } else {
          setResult(parsed);
          if (parsed.undo?.state !== "available") setPreviewOpen(false);
          if (parsed.undo?.state === "done") await loadKeptGroup();
          return;
        }
      }
    } catch {
      uncertain = true;
    } finally {
      if (!uncertain) setUndoBusy(false);
    }
    if (uncertain) {
      try {
        await loadResult();
      } finally {
        setUndoBusy(false);
      }
    }
  }

  if (loading && !result) {
    return (
      <Card aria-busy="true" className="flex flex-col gap-3 p-5">
        <div className="h-6 w-52 animate-pulse rounded-lg bg-muted" />
        <div className="h-24 w-full animate-pulse rounded-xl bg-muted" />
        <p className="text-sm text-muted-foreground">Chargement du résultat de l’import…</p>
      </Card>
    );
  }

  if (!result) {
    return (
      <Card className="flex flex-col items-start gap-4 p-5">
        <div
          role="alert"
          className="flex items-start gap-2.5 rounded-xl border border-danger/30 bg-danger/10 p-3.5 text-sm text-danger-foreground"
        >
          <AlertCircle aria-hidden="true" className="mt-0.5 size-4 shrink-0" />
          <span>{importDraftErrorMessage(errorCode ?? undefined)}</span>
        </div>
        <div className="flex flex-wrap gap-2">
          <Button
            className="min-h-11"
            onClick={() => void loadResult()}
            size="operational"
            type="button"
            variant="outline"
          >
            <RefreshCw aria-hidden="true" />
            Réessayer
          </Button>
          <Button className="min-h-11" onClick={() => onBack()} size="operational" type="button" variant="outline">
            <ArrowLeft aria-hidden="true" />
            Retour à l’import
          </Button>
        </div>
      </Card>
    );
  }

  const siteTimezone = sites.find((site) => site.id.toLowerCase() === result.siteId.toLowerCase())?.timezone ?? MOROCCO_TIME_ZONE;
  const totalRows = result.previewCounts.total;
  const processedRows = result.counts.imported + result.counts.refused + result.counts.skipped;
  const progressValue = Math.min(totalRows, Math.max(0, processedRows));
  const blocked = blockedMessage(result);
  const busy = busyAction !== null || undoBusy;
  const refusalLink = `/dashboard/members/import/drafts/${draftId}/refused.csv?organization=${encodeURIComponent(organizationId)}`;
  const importedLabel = `${result.counts.imported} ${plural(result.counts.imported, "membre")} enregistré${result.counts.imported > 1 ? "s" : ""}`;
  const refusedLabel = `${result.counts.refused} ${plural(result.counts.refused, "ligne")} refusée${result.counts.refused > 1 ? "s" : ""}`;
  const removedLabel = `${undo.removed} ${plural(undo.removed, "membre")} retiré${undo.removed > 1 ? "s" : ""}`;
  const keptLabel = `${undo.kept} conservé${undo.kept > 1 ? "s" : ""}`;
  const removableLabel = previewSummary
    ? `${previewSummary.removable} ${plural(previewSummary.removable, "membre")} ${previewSummary.removable > 1 ? "seront retirés" : "sera retiré"}, ${previewSummary.kept} ${previewSummary.kept > 1 ? "resteront" : "restera"}`
    : "";
  const confirmLabel = previewSummary
    ? previewSummary.removable === 0
      ? "Terminer l’annulation"
      : `Retirer ${previewSummary.removable} ${plural(previewSummary.removable, "membre")}`
    : "Retirer";
  const panelHeading = undoState === "started" ? "Reprendre l’annulation" : "Annuler l’import";

  return (
    <div className="flex min-w-0 flex-col gap-5" aria-busy={busy}>
      <div className="flex flex-wrap items-center justify-between gap-3">
        <Button className="min-h-11" disabled={busy} onClick={() => onBack()} size="operational" type="button" variant="outline">
          <ArrowLeft aria-hidden="true" />
          Retour à l’import
        </Button>
        <StatusPill
          label={undoState === "done"
            ? "Import annulé"
            : result.status === "imported"
              ? "Import terminé"
              : result.running
                ? "Import en cours"
                : result.blockedReason
                  ? "Import en pause"
                  : "Import à continuer"}
          tone={undoState === "done"
            ? "neutral"
            : result.status === "imported"
              ? "positive"
              : result.blockedReason
                ? "caution"
                : "info"}
        />
      </div>

      {actionError ? <StatusMessage label="Attention" tone="critical">{actionError}</StatusMessage> : null}
      {undoError ? <StatusMessage label="Attention" tone="critical">{undoError}</StatusMessage> : null}
      {result.status === "imported" && undoState !== "done" ? (
        <StatusMessage label="Import terminé" tone="positive">
          {importedLabel}{result.counts.refused > 0 ? `, ${refusedLabel}` : ""}.
        </StatusMessage>
      ) : null}
      {undoState === "done" ? (
        <StatusMessage label="Import annulé" tone="positive">
          {removedLabel}, {keptLabel}.
        </StatusMessage>
      ) : null}
      {undoState === "started" ? (
        <StatusMessage label="Annulation non terminée" tone="caution">
          Certains membres ont déjà été retirés. {undo.availableUntil ? "Reprenez l’annulation pour terminer." : "Le délai d’annulation est dépassé."}
        </StatusMessage>
      ) : null}
      {blocked ? <StatusMessage label="Import en pause" tone="caution">{blocked}</StatusMessage> : null}
      {result.running ? (
        <StatusMessage label="Import en cours" tone="neutral">
          Les membres sont enregistrés par groupes. Utilisez Actualiser pour voir les derniers chiffres.
        </StatusMessage>
      ) : null}

      <Card className="flex min-w-0 flex-col gap-4 p-5">
        <div className="flex flex-col gap-1">
          <h2 className="text-base font-semibold text-foreground">Résultat de l’import</h2>
          <p className="text-sm text-muted-foreground [overflow-wrap:anywhere]">
            Site : <span className="font-medium text-foreground">{result.siteName}</span>
          </p>
          <p className="text-xs text-muted-foreground">
            Confirmé le <span className="tabular-nums">{formatSiteDateTime(result.confirmedAt, siteTimezone)}</span> · Lignes conservées jusqu’au <span className="tabular-nums">{formatSiteDateTime(result.expiresAt, siteTimezone)}</span>
          </p>
        </div>

        <div className="flex flex-col gap-2">
          <progress
            aria-label="Progression de l’import"
            className="h-2 w-full accent-primary"
            max={totalRows || 1}
            value={progressValue}
          />
          <p className="text-sm text-muted-foreground tabular-nums" role="status">
            {progressValue} sur {totalRows} ligne{totalRows > 1 ? "s" : ""} traitée{totalRows > 1 ? "s" : ""}
          </p>
        </div>

        <dl className="grid grid-cols-2 gap-2 sm:grid-cols-4">
          {[
            ["Membres enregistrés", result.counts.imported],
            ["Lignes refusées", result.counts.refused],
            ["En attente", result.counts.waiting],
            ["Ignorées", result.counts.skipped],
          ].map(([label, value]) => (
            <div key={label} className="flex flex-col rounded-xl border border-border bg-background p-3">
              <dt className="text-xs text-muted-foreground">{label}</dt>
              <dd className="text-lg font-semibold tabular-nums">{value}</dd>
            </div>
          ))}
        </dl>

        <div className="flex flex-col gap-2 rounded-xl border border-border bg-muted/40 p-3.5 text-sm text-muted-foreground">
          <p>
            Lignes sélectionnées : <span className="font-medium text-foreground tabular-nums">{result.previewCounts.selected}</span> sur {result.previewCounts.total} ligne{result.previewCounts.total > 1 ? "s" : ""} du fichier.
          </p>
          {result.freePlaces.memberLimit !== null ? (
            <p className="tabular-nums">
              Limite : {result.freePlaces.memberLimit} membre{result.freePlaces.memberLimit > 1 ? "s" : ""} · Utilisés : {result.freePlaces.membersUsed} · Places libres : {result.freePlaces.freePlaces ?? 0}
            </p>
          ) : null}
          <p>
            Les membres avec une formule et une date de fin sont couverts jusqu’à cette date et apparaissent « Repris de votre ancien fichier ». Les autres apparaissent « Sans abonnement ». Aucun paiement ni montant impayé n’est créé.
          </p>
        </div>

        {result.refusedCsvAvailable ? (
          <div className="flex flex-col gap-2">
            <a className={SECONDARY_ACTION_CLASS} download href={refusalLink}>
              <Download aria-hidden="true" className="mr-2 size-4" />
              Télécharger les lignes refusées (CSV)
            </a>
            <p className="text-xs text-muted-foreground">
              Corrigez ces lignes puis importez de nouveau le fichier.
            </p>
          </div>
        ) : result.counts.refused > 0 && result.expired ? (
          <p className="text-xs text-muted-foreground">
            Les lignes refusées ont été supprimées 7 jours après la confirmation.
          </p>
        ) : null}

        {undoState === "available" || undoState === "started" ? (
          <section aria-label="Annulation de l’import" className="grid min-w-0 gap-3 text-sm">
            {undo.availableUntil ? (
              <p>
                Possible jusqu’au <time dateTime={undo.availableUntil}>{formatSiteDateTime(undo.availableUntil, siteTimezone)}</time>.
              </p>
            ) : null}
            {undoState === "available" ? (
              <div>
                <Button
                  ref={undoButtonRef}
                  className="min-h-11"
                  disabled={busy}
                  onClick={openUndoPanel}
                  size="operational"
                  type="button"
                  variant="outline"
                >
                  Annuler l’import
                </Button>
              </div>
            ) : undo.availableUntil ? (
              <div>
                <Button
                  ref={resumeButtonRef}
                  className="min-h-11"
                  disabled={busy}
                  onClick={openUndoPanel}
                  size="operational"
                  type="button"
                  variant="outline"
                >
                  Reprendre l’annulation
                </Button>
              </div>
            ) : null}

            {previewOpen ? (
              <div
                role="region"
                aria-labelledby={`undo-panel-heading-${draftId}`}
                className="grid min-w-0 gap-3 rounded-xl border border-border bg-background p-4"
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <h3
                    id={`undo-panel-heading-${draftId}`}
                    ref={undoHeadingRef}
                    tabIndex={-1}
                    className="text-base font-semibold text-foreground outline-none"
                  >
                    {panelHeading}
                  </h3>
                  <Button
                    className="min-h-11"
                    disabled={undoBusy}
                    onClick={closeUndoPanel}
                    size="operational"
                    type="button"
                    variant="outline"
                  >
                    Retour
                  </Button>
                </div>

                {previewLoading ? (
                  <p role="status" className="text-sm text-muted-foreground">Chargement de l’aperçu…</p>
                ) : previewError ? (
                  <div role="alert" className="grid min-w-0 gap-2 rounded-xl border border-danger/30 bg-danger/10 p-3.5 text-sm text-danger-foreground">
                    <p>{previewError}</p>
                    <div className="flex flex-wrap gap-2">
                      <Button
                        className="min-h-11"
                        disabled={busy}
                        onClick={() => void loadInitialPreview()}
                        size="operational"
                        type="button"
                        variant="outline"
                      >
                        Réessayer
                      </Button>
                      <Button
                        className="min-h-11"
                        disabled={undoBusy}
                        onClick={closeUndoPanel}
                        size="operational"
                        type="button"
                        variant="outline"
                      >
                        Retour
                      </Button>
                    </div>
                  </div>
                ) : previewSummary ? (
                  <>
                    {previewSummary.removable === 0 ? (
                      <p className="text-sm font-medium text-foreground">Aucun membre à retirer.</p>
                    ) : (
                      <p className="text-sm font-medium text-foreground tabular-nums">{removableLabel}.</p>
                    )}
                    <p className="text-xs text-muted-foreground">Un fichier déjà téléchargé ne peut pas être repris.</p>

                    <div className="grid min-w-0 gap-2">
                      <h4 className="text-sm font-semibold text-foreground">Membres conservés</h4>
                      <UndoMemberList
                        members={keptMembers}
                        timezone={siteTimezone}
                        onMore={() => void loadMoreKept()}
                        more={keptMore}
                        loading={keptLoading}
                        error={keptError}
                        emptyText="Aucun membre conservé."
                      />
                    </div>

                    <div className="grid min-w-0 gap-2">
                      <Button
                        aria-expanded={removedOpen}
                        className="min-h-11 justify-self-start"
                        disabled={busy}
                        onClick={toggleRemoved}
                        size="operational"
                        type="button"
                        variant="outline"
                      >
                        {removedOpen
                          ? "Masquer les membres retirés"
                          : `Afficher les membres retirés (${previewSummary.removable})`}
                      </Button>
                      {removedOpen ? (
                        <UndoMemberList
                          members={removedMembers}
                          timezone={siteTimezone}
                          onMore={removedLoaded ? () => void loadRemoved() : undefined}
                          more={removedMore}
                          loading={removedLoading}
                          error={removedError}
                          emptyText="Aucun membre à retirer."
                        />
                      ) : null}
                    </div>

                    {previewSummary.state !== "done" ? (
                      <div className="flex flex-wrap gap-2">
                        <Button
                          aria-busy={undoBusy}
                          className="min-h-11"
                          disabled={busy}
                          onClick={() => void submitUndo()}
                          size="operational"
                          type="button"
                          variant="destructive"
                        >
                          {confirmLabel}
                        </Button>
                      </div>
                    ) : null}
                  </>
                ) : null}
              </div>
            ) : null}
          </section>
        ) : null}

        {undoState === "done" ? (
          <section aria-label="Membres conservés" className="grid min-w-0 gap-2 text-sm">
            <h3 className="text-sm font-semibold text-foreground">Membres conservés</h3>
            {keptLoaded || keptMembers.length > 0 ? (
              <UndoMemberList
                members={keptMembers}
                timezone={siteTimezone}
                onMore={() => void loadMoreKept()}
                more={keptMore}
                loading={keptLoading}
                error={keptError}
                emptyText="Aucun membre conservé."
              />
            ) : undo.kept === 0 ? (
              <p className="text-sm text-muted-foreground">Aucun membre conservé.</p>
            ) : (
              <div className="grid min-w-0 justify-items-start gap-2">
                <Button
                  className="min-h-11"
                  disabled={keptLoading || undoBusy}
                  onClick={() => void loadKeptGroup()}
                  size="operational"
                  type="button"
                  variant="outline"
                >
                  {keptLoading ? "Chargement…" : keptError ? "Réessayer" : "Voir les membres conservés"}
                </Button>
                {keptError ? (
                  <p role="alert" className="text-sm text-danger-foreground">{keptError}</p>
                ) : null}
              </div>
            )}
          </section>
        ) : null}

        <div className="flex flex-col gap-2 sm:flex-row sm:flex-wrap">
          {result.canContinue ? (
            <Button
              className="min-h-11"
              disabled={busy}
              onClick={() => void continueImport()}
              size="operational"
              type="button"
            >
              <Play aria-hidden="true" />
              {busyAction === "continue" ? "Import en cours…" : "Continuer"}
            </Button>
          ) : null}
          <Button
            className="min-h-11"
            disabled={busy}
            onClick={() => void refreshResult()}
            size="operational"
            type="button"
            variant="outline"
          >
            <RefreshCw aria-hidden="true" className={busyAction === "refresh" ? "animate-spin" : undefined} />
            {busyAction === "refresh" ? "Mise à jour…" : "Actualiser"}
          </Button>
        </div>
      </Card>
    </div>
  );
}
