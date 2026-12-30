"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { AlertCircle, ArrowLeft, CalendarClock, Save, Trash2, Upload } from "lucide-react";

import { EmptyState } from "@/components/empty-state";
import { StatusPill, StatusMessage } from "@/components/status";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Dialog, DialogActions, DialogContent, DialogHeader } from "@/components/ui/dialog";
import { formatSiteDateTime, MOROCCO_TIME_ZONE } from "@/lib/format";
import {
  importDraftErrorCode,
  importDraftErrorMessage,
  importDraftSelectionMessage,
  IMPORT_DRAFT_ROW_STATE_LABELS,
  validateImportDraftCancelResult,
  validateImportDraftDetail,
  validateImportDraftRowPatchResult,
  validateImportDraftSaved,
  validateImportDraftSelectionResult,
  validateMemberImportResult,
  type ImportDraftDetail,
  type ImportDraftRow,
  type ImportDraftRowPatch,
  type ImportDraftRowPatchResult,
  type ImportDraftRowState,
  type MemberImportResult,
} from "../contracts";
import { MemberImportDraftRowCard } from "./member-import-draft-row";

interface SiteOption {
  id: string;
  name: string;
  timezone: string;
}

const FILTERS: ReadonlyArray<{ value: ImportDraftRowState | ""; label: string }> = [
  { value: "", label: "Toutes" },
  { value: "ready", label: "Prêtes" },
  { value: "duplicate", label: "Doublons" },
  { value: "error", label: "À corriger" },
  { value: "skipped", label: "Ignorées" },
];

function applyRowPatchResult(
  previous: ImportDraftDetail,
  result: ImportDraftRowPatchResult,
  filter: ImportDraftRowState | "",
): ImportDraftDetail {
  const returned = new Map<number, ImportDraftRow>();
  for (const row of [result.row, ...result.affected]) returned.set(row.rowNumber, row);
  const selected = new Set(previous.selectedRowNumbers);
  for (const row of returned.values()) {
    if (row.selected) selected.add(row.rowNumber);
    else selected.delete(row.rowNumber);
  }
  let items = previous.rows.items.map((row) => returned.get(row.rowNumber) ?? row);
  let totalFiltered = previous.rows.totalFiltered;
  if (filter) {
    const before = items.length;
    items = items.filter((row) => row.state === filter);
    totalFiltered = Math.max(0, totalFiltered - (before - items.length));
  } else {
    totalFiltered = result.counts.total;
  }
  const pageSize = previous.rows.pageSize;
  return {
    ...previous,
    counts: result.counts,
    freePlaces: result.freePlaces,
    selectedRowNumbers: Array.from(selected).sort((a, b) => a - b),
    rows: {
      ...previous.rows,
      items,
      totalFiltered,
      totalPages: Math.ceil(totalFiltered / pageSize),
      hasMore: previous.rows.page * pageSize < totalFiltered,
    },
  };
}

export function MemberImportDraftWorkspace({
  organizationId,
  draftId,
  sites,
  onBack,
  onImported,
}: {
  organizationId: string;
  draftId: string;
  sites: SiteOption[];
  onBack: (notice?: string) => void;
  onImported: (result: MemberImportResult) => void;
}) {
  const [detail, setDetail] = useState<ImportDraftDetail | null>(null);
  const [filter, setFilter] = useState<ImportDraftRowState | "">("");
  const [page, setPage] = useState(1);
  const [loading, setLoading] = useState(true);
  const [errorCode, setErrorCode] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [noticeTone, setNoticeTone] = useState<"positive" | "caution">("positive");
  const [cancelOpen, setCancelOpen] = useState(false);
  const [cancelError, setCancelError] = useState<string | null>(null);
  const [importOpen, setImportOpen] = useState(false);
  const [importError, setImportError] = useState<string | null>(null);
  const requestRef = useRef(0);

  const loadDetail = useCallback(async (
    statusFilter: ImportDraftRowState | "",
    targetPage: number,
    signal?: AbortSignal,
  ) => {
    const requestId = ++requestRef.current;
    const query = new URLSearchParams({
      organization: organizationId,
      page: String(targetPage),
      pageSize: "25",
    });
    if (statusFilter) query.set("status", statusFilter);
    try {
      const response = await fetch(`/dashboard/members/import/drafts/${draftId}?${query}`, {
        cache: "no-store",
        signal,
      });
      const payload: unknown = await response.json().catch(() => null);
      if (requestId !== requestRef.current) return;
      if (!response.ok) {
        setDetail(null);
        setErrorCode(importDraftErrorCode(payload) ?? "DRAFT_UNAVAILABLE");
        setLoading(false);
        return;
      }
      const parsed = validateImportDraftDetail(payload);
      if (!parsed) {
        setDetail(null);
        setErrorCode("MALFORMED_RESPONSE");
        setLoading(false);
        return;
      }
      if (statusFilter && parsed.rows.items.length === 0 && parsed.counts[statusFilter] > 0) {
        const lastPage = Math.max(1, Math.ceil(parsed.counts[statusFilter] / parsed.rows.pageSize));
        if (lastPage < targetPage) {
          setLoading(true);
          setPage(lastPage);
          return;
        }
      }
      setDetail(parsed);
      setErrorCode(null);
      setLoading(false);
    } catch (error) {
      if (signal?.aborted || (error instanceof DOMException && error.name === "AbortError")) return;
      if (requestId !== requestRef.current) return;
      setDetail(null);
      setErrorCode("NETWORK_FAILURE");
      setLoading(false);
    }
  }, [draftId, organizationId]);

  useEffect(() => {
    const controller = new AbortController();
    const timer = setTimeout(() => {
      void loadDetail(filter, page, controller.signal);
    }, 0);
    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [filter, loadDetail, page]);

  const siteTimezone = detail
    ? (sites.find((site) => site.id.toLowerCase() === detail.siteId.toLowerCase())?.timezone ?? MOROCCO_TIME_ZONE)
    : MOROCCO_TIME_ZONE;

  async function applyPatch(rowNumber: number, patch: ImportDraftRowPatch, successNotice: string): Promise<boolean> {
    setBusy(true);
    setActionError(null);
    setNotice(null);
    try {
      const response = await fetch(
        `/dashboard/members/import/drafts/${draftId}/rows/${rowNumber}?organization=${encodeURIComponent(organizationId)}`,
        {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(patch),
        },
      );
      const payload: unknown = await response.json().catch(() => null);
      if (!response.ok) {
        setActionError(importDraftErrorMessage(importDraftErrorCode(payload)));
        return false;
      }
      const parsed = validateImportDraftRowPatchResult(payload);
      if (!parsed) {
        setActionError(importDraftErrorMessage(undefined));
        return false;
      }
      if (detail) {
        const nextDetail = applyRowPatchResult(detail, parsed, filter);
        setDetail(nextDetail);
        if (filter && nextDetail.rows.items.length === 0 && parsed.counts[filter] > 0) {
          const targetPage = Math.min(page, Math.max(1, Math.ceil(parsed.counts[filter] / detail.rows.pageSize)));
          setLoading(true);
          if (targetPage !== page) setPage(targetPage);
          else void loadDetail(filter, targetPage);
        }
      }
      if (parsed.newlyReadyUnselected.length > 0) {
        const count = parsed.newlyReadyUnselected.length;
        const shown = parsed.newlyReadyUnselected.slice(0, 5).join(", ");
        setNoticeTone("caution");
        setNotice(count > 1
          ? `${successNotice} ${count} lignes sont devenues prêtes mais ne sont pas sélectionnées, faute de place : ${shown}${count > 5 ? "…" : ""}.`
          : `${successNotice} La ligne ${shown} est devenue prête mais n’est pas sélectionnée, faute de place.`);
      } else {
        setNoticeTone("positive");
        setNotice(successNotice);
      }
      return true;
    } catch {
      setActionError(importDraftErrorMessage(undefined));
      return false;
    } finally {
      setBusy(false);
    }
  }

  async function sendSelection(payload: { selectedRowNumbers: number[] } | { action: "selectFirstReady" }) {
    setBusy(true);
    setActionError(null);
    setNotice(null);
    try {
      const response = await fetch(
        `/dashboard/members/import/drafts/${draftId}/selection?organization=${encodeURIComponent(organizationId)}`,
        {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(payload),
        },
      );
      const payloadBody: unknown = await response.json().catch(() => null);
      if (!response.ok) {
        setActionError(importDraftErrorMessage(importDraftErrorCode(payloadBody)));
        return;
      }
      const parsed = validateImportDraftSelectionResult(payloadBody);
      if (!parsed) {
        setActionError(importDraftErrorMessage(undefined));
        return;
      }
      const selectedSet = new Set(parsed.selectedRowNumbers);
      setDetail((prev) => prev ? {
        ...prev,
        counts: parsed.counts,
        freePlaces: parsed.freePlaces,
        selectedRowNumbers: parsed.selectedRowNumbers,
        rows: {
          ...prev.rows,
          items: prev.rows.items.map((row) => row.state === "ready"
            ? { ...row, selected: selectedSet.has(row.rowNumber) }
            : row),
        },
      } : prev);
      setNotice(`Sélection mise à jour : ${parsed.counts.selected} ligne${parsed.counts.selected > 1 ? "s" : ""} prête${parsed.counts.selected > 1 ? "s" : ""} sélectionnée${parsed.counts.selected > 1 ? "s" : ""}.`);
    } catch {
      setActionError(importDraftErrorMessage(undefined));
    } finally {
      setBusy(false);
    }
  }

  function rejectSelectionLimit(next: number[]): boolean {
    if (!detail) return false;
    const freePlaces = detail.freePlaces.freePlaces;
    if (freePlaces !== null && next.length > freePlaces) {
      setNotice(null);
      setActionError(importDraftErrorMessage("IMPORT_SELECTION_LIMIT_REACHED"));
      return true;
    }
    return false;
  }

  async function toggleSelected(rowNumber: number, selected: boolean) {
    if (!detail) return;
    const current = detail.selectedRowNumbers;
    const next = selected
      ? Array.from(new Set([...current, rowNumber])).sort((a, b) => a - b)
      : current.filter((value) => value !== rowNumber);
    if (selected && rejectSelectionLimit(next)) return;
    await sendSelection({ selectedRowNumbers: next });
  }

  async function clearSelection() {
    await sendSelection({ selectedRowNumbers: [] });
  }

  async function selectFirstReady() {
    await sendSelection({ action: "selectFirstReady" });
  }

  async function selectCurrentPage() {
    if (!detail) return;
    const ready = detail.rows.items.filter((row) => row.state === "ready").map((row) => row.rowNumber);
    const next = Array.from(new Set([...detail.selectedRowNumbers, ...ready])).sort((a, b) => a - b);
    if (rejectSelectionLimit(next)) return;
    await sendSelection({ selectedRowNumbers: next });
  }

  async function clearCurrentPage() {
    if (!detail) return;
    const onPage = new Set(detail.rows.items.filter((row) => row.state === "ready").map((row) => row.rowNumber));
    const next = detail.selectedRowNumbers.filter((value) => !onPage.has(value));
    await sendSelection({ selectedRowNumbers: next });
  }

  async function saveDraft() {
    setBusy(true);
    setActionError(null);
    setNotice(null);
    try {
      const response = await fetch(
        `/dashboard/members/import/drafts/${draftId}/save?organization=${encodeURIComponent(organizationId)}`,
        { method: "POST" },
      );
      const payload: unknown = await response.json().catch(() => null);
      if (!response.ok) {
        setActionError(importDraftErrorMessage(importDraftErrorCode(payload)));
        return;
      }
      const parsed = validateImportDraftSaved(payload);
      if (!parsed) {
        setActionError(importDraftErrorMessage(undefined));
        return;
      }
      setDetail((prev) => prev ? {
        ...prev,
        ...parsed,
        rows: prev.rows,
        selectedRowNumbers: prev.selectedRowNumbers,
      } : prev);
      const timezone = sites.find((site) => site.id.toLowerCase() === parsed.siteId.toLowerCase())?.timezone ?? MOROCCO_TIME_ZONE;
      setNotice(`Brouillon enregistré. Il sera supprimé le ${formatSiteDateTime(parsed.expiresAt, timezone)}.`);
    } catch {
      setActionError(importDraftErrorMessage(undefined));
    } finally {
      setBusy(false);
    }
  }

  async function confirmImport() {
    setBusy(true);
    setImportError(null);
    setActionError(null);
    setNotice(null);
    try {
      const response = await fetch(
        `/dashboard/members/import/drafts/${draftId}/import?organization=${encodeURIComponent(organizationId)}`,
        { method: "POST" },
      );
      const payload: unknown = await response.json().catch(() => null);
      if (!response.ok) {
        setImportError(importDraftErrorMessage(importDraftErrorCode(payload)));
        return;
      }
      const parsed = validateMemberImportResult(payload);
      if (!parsed) {
        setImportError(importDraftErrorMessage(undefined));
        return;
      }
      setImportOpen(false);
      onImported(parsed);
    } catch {
      setImportError(importDraftErrorMessage(undefined));
    } finally {
      setBusy(false);
    }
  }

  async function cancelDraft() {
    setBusy(true);
    setCancelError(null);
    setActionError(null);
    setNotice(null);
    try {
      const response = await fetch(
        `/dashboard/members/import/drafts/${draftId}/cancel?organization=${encodeURIComponent(organizationId)}`,
        { method: "POST" },
      );
      const payload: unknown = await response.json().catch(() => null);
      if (!response.ok) {
        setCancelError(importDraftErrorMessage(importDraftErrorCode(payload)));
        return;
      }
      const parsed = validateImportDraftCancelResult(payload);
      if (!parsed) {
        setCancelError(importDraftErrorMessage(undefined));
        return;
      }
      setCancelOpen(false);
      onBack("Import annulé. Le brouillon et toutes ses lignes ont été supprimés. Aucun membre n’a été enregistré.");
    } catch {
      setCancelError(importDraftErrorMessage(undefined));
    } finally {
      setBusy(false);
    }
  }

  if (loading && !detail) {
    return (
      <Card aria-busy="true" className="flex flex-col gap-3 p-5">
        <div className="h-6 w-52 animate-pulse rounded-lg bg-muted" />
        <div className="h-24 w-full animate-pulse rounded-xl bg-muted" />
        <p className="text-sm text-muted-foreground">Chargement du brouillon…</p>
      </Card>
    );
  }

  if (!detail) {
    return (
      <Card className="flex flex-col items-start gap-4 p-5">
        <div
          role="alert"
          className="flex items-start gap-2.5 rounded-xl border border-danger/30 bg-danger/10 p-3.5 text-sm text-danger-foreground"
        >
          <AlertCircle aria-hidden="true" className="mt-0.5 size-4 shrink-0" />
          <span>{importDraftErrorMessage(errorCode ?? undefined)}</span>
        </div>
        <Button className="min-h-11" onClick={() => onBack()} size="operational" type="button" variant="outline">
          <ArrowLeft aria-hidden="true" />
          Retour aux brouillons
        </Button>
      </Card>
    );
  }

  const overflow = detail.freePlaces.freePlaces !== null && detail.counts.ready > detail.freePlaces.freePlaces;
  const expiresLabel = formatSiteDateTime(detail.expiresAt, siteTimezone);
  const firstReadyCount = detail.freePlaces.freePlaces === null
    ? detail.counts.ready
    : Math.min(detail.counts.ready, detail.freePlaces.freePlaces);
  const pageReadyRowNumbers = detail.rows.items.filter((row) => row.state === "ready").map((row) => row.rowNumber);
  const selectedSet = new Set(detail.selectedRowNumbers);
  const pageUnselectedReady = pageReadyRowNumbers.filter((rowNumber) => !selectedSet.has(rowNumber));
  const pageSelectedReady = pageReadyRowNumbers.filter((rowNumber) => selectedSet.has(rowNumber));

  return (
    <div className="flex flex-col gap-5" aria-busy={busy}>
      <div className="flex flex-wrap items-center justify-between gap-3">
        <Button className="min-h-11" disabled={busy} onClick={() => onBack()} size="operational" type="button" variant="outline">
          <ArrowLeft aria-hidden="true" />
          Retour aux brouillons
        </Button>
        <StatusPill label="Brouillon privé" tone="neutral" />
      </div>

      {notice ? <StatusMessage label={noticeTone === "caution" ? "Attention" : "Enregistré"} tone={noticeTone}>{notice}</StatusMessage> : null}
      {actionError ? <StatusMessage label="Attention" tone="critical">{actionError}</StatusMessage> : null}
      {loading ? (
        <p aria-live="polite" className="text-sm text-muted-foreground">Mise à jour du brouillon…</p>
      ) : null}

      <Card className="flex flex-col gap-4 p-5">
        <div className="flex flex-col gap-1">
          <h2 className="text-base font-semibold text-foreground">Vérifier et corriger les lignes</h2>
          <p className="text-sm text-muted-foreground">
            Site : <span className="font-medium text-foreground">{detail.siteName}</span> · {detail.totalRows} ligne{detail.totalRows > 1 ? "s" : ""} dans le fichier
          </p>
        </div>

        <div className="flex items-start gap-2.5 rounded-xl border border-border bg-muted/40 p-3.5 text-sm text-muted-foreground">
          <CalendarClock aria-hidden="true" className="mt-0.5 size-4 shrink-0 text-primary" />
          <p>
            {detail.prepared
              ? "L’équipe GymTrack a préparé ce fichier. Vérifiez les lignes, puis importez-les ou refusez l’import avant le "
              : detail.savedOnPurpose ? "Brouillon enregistré : suppression automatique le "
              : "Suppression automatique dans 24 heures, le "}
            <span className="font-medium text-foreground tabular-nums">{expiresLabel}</span>
            {detail.prepared ? ". Sans réponse, il sera supprimé et aucun membre ne sera enregistré."
              : detail.savedOnPurpose ? " (7 jours à partir du premier enregistrement)." : ". Enregistrez le brouillon pour le garder 7 jours."}
          </p>
        </div>

        <dl className="grid grid-cols-2 gap-2 sm:grid-cols-4">
          {[
            ["Total", detail.counts.total],
            ["Prêtes", detail.counts.ready],
            ["Doublons", detail.counts.duplicate],
            ["À corriger", detail.counts.error],
            ["Ignorées", detail.counts.skipped],
            ["Corrigées", detail.counts.corrected],
            ["Sélectionnées", detail.counts.selected],
          ].map(([label, value]) => (
            <div key={label} className="flex flex-col rounded-xl border border-border bg-background p-3">
              <dt className="text-xs text-muted-foreground">{label}</dt>
              <dd className="text-lg font-semibold tabular-nums">{value}</dd>
            </div>
          ))}
        </dl>

        <div className={`flex flex-col gap-2 rounded-xl border p-3.5 text-sm ${overflow ? "border-warning-border bg-warning text-warning-foreground" : "border-border bg-muted/40 text-muted-foreground"}`}>
          <p>{importDraftSelectionMessage(detail)}</p>
          {detail.freePlaces.memberLimit !== null ? (
            <p className="tabular-nums">
              Limite : {detail.freePlaces.memberLimit} membre{detail.freePlaces.memberLimit > 1 ? "s" : ""} · Utilisés : {detail.freePlaces.membersUsed} · Places libres : {detail.freePlaces.freePlaces ?? 0}
            </p>
          ) : null}
          <div className="flex flex-wrap gap-2">
            {firstReadyCount > 0 ? (
              <Button className="min-h-11" disabled={busy} onClick={() => void selectFirstReady()} size="operational" type="button" variant="outline">
                Sélectionner les {firstReadyCount} premières lignes prêtes
              </Button>
            ) : null}
            {pageUnselectedReady.length > 0 ? (
              <Button className="min-h-11" disabled={busy} onClick={() => void selectCurrentPage()} size="operational" type="button" variant="outline">
                Sélectionner la page
              </Button>
            ) : null}
            {pageSelectedReady.length > 0 ? (
              <Button className="min-h-11" disabled={busy} onClick={() => void clearCurrentPage()} size="operational" type="button" variant="outline">
                Désélectionner la page
              </Button>
            ) : null}
            {detail.counts.selected > 0 ? (
              <Button className="min-h-11" disabled={busy} onClick={() => void clearSelection()} size="operational" type="button" variant="outline">
                Tout désélectionner
              </Button>
            ) : null}
          </div>
        </div>

        <div className="flex flex-col gap-2 sm:flex-row sm:flex-wrap">
          <Button
            className="min-h-11"
            disabled={busy || detail.counts.selected === 0}
            onClick={() => {
              setImportError(null);
              setImportOpen(true);
            }}
            size="operational"
            type="button"
          >
            <Upload aria-hidden="true" />
            Importer les membres
          </Button>
          <Button
            className="min-h-11"
            disabled={busy || detail.savedOnPurpose}
            onClick={() => void saveDraft()}
            size="operational"
            type="button"
            variant="outline"
          >
            <Save aria-hidden="true" />
            {detail.savedOnPurpose ? "Brouillon enregistré" : "Enregistrer le brouillon"}
          </Button>
          <Button
            className="min-h-11"
            disabled={busy}
            onClick={() => {
              setCancelError(null);
              setCancelOpen(true);
            }}
            size="operational"
            type="button"
            variant="destructive"
          >
            <Trash2 aria-hidden="true" />
            {detail.prepared ? "Refuser l’import" : "Annuler l’import"}
          </Button>
        </div>
        {detail.counts.selected === 0 ? (
          <p className="text-xs text-muted-foreground">
            Sélectionnez au moins une ligne prête avant de lancer l’import.
          </p>
        ) : null}
      </Card>

      <Card className="flex flex-col gap-4 p-5">
        <div className="flex flex-col gap-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h2 className="text-base font-semibold text-foreground">Lignes du fichier</h2>
            <span className="text-sm text-muted-foreground tabular-nums">
              {detail.rows.totalFiltered} ligne{detail.rows.totalFiltered > 1 ? "s" : ""}
              {filter ? " dans ce filtre" : ""}
            </span>
          </div>
          <div className="flex flex-wrap gap-2" role="group" aria-label="Filtrer les lignes par état">
            {FILTERS.map((item) => (
              <Button
                key={item.value || "all"}
                aria-pressed={filter === item.value}
                className="min-h-11"
                disabled={busy}
                onClick={() => {
                  if (filter !== item.value) {
                    setLoading(true);
                    setFilter(item.value);
                    setPage(1);
                  }
                  setNotice(null);
                  setActionError(null);
                }}
                size="operational"
                type="button"
                variant={filter === item.value ? "default" : "outline"}
              >
                {item.label}
              </Button>
            ))}
          </div>
        </div>

        {detail.rows.items.length === 0 ? (
          <EmptyState
            title="Aucune ligne à afficher"
            description={filter
              ? `Aucune ligne n’est dans l’état « ${IMPORT_DRAFT_ROW_STATE_LABELS[filter]} » sur ce brouillon.`
              : "Ce brouillon ne contient aucune ligne."}
          />
        ) : (
          <ul className="flex flex-col gap-3">
            {detail.rows.items.map((row) => (
              <MemberImportDraftRowCard
                key={row.rowNumber}
                busy={busy}
                onPatch={applyPatch}
                onToggleSelected={toggleSelected}
                row={row}
              />
            ))}
          </ul>
        )}

        {detail.rows.totalPages > 1 ? (
          <nav aria-label="Pages des lignes" className="flex flex-wrap items-center justify-between gap-3">
            <Button
              className="min-h-11"
              disabled={busy || page <= 1}
              onClick={() => {
                setLoading(true);
                setPage((value) => Math.max(1, value - 1));
              }}
              size="operational"
              type="button"
              variant="outline"
            >
              Page précédente
            </Button>
            <span className="text-sm text-muted-foreground tabular-nums">
              Page {detail.rows.page} sur {detail.rows.totalPages}
            </span>
            <Button
              className="min-h-11"
              disabled={busy || !detail.rows.hasMore}
              onClick={() => {
                setLoading(true);
                setPage((value) => value + 1);
              }}
              size="operational"
              type="button"
              variant="outline"
            >
              Page suivante
            </Button>
          </nav>
        ) : null}
      </Card>

      <Dialog open={importOpen} onOpenChange={(open) => { if (!open && !busy) { setImportOpen(false); setImportError(null); } }}>
        <DialogContent className="sm:max-w-md" lang="fr-MA">
          <DialogHeader
            title="Importer les membres ?"
            description={detail.siteName}
          />
          <div className="mt-2 space-y-4">
            <p className="text-sm">
              {detail.counts.selected} ligne{detail.counts.selected > 1 ? "s" : ""} sélectionnée{detail.counts.selected > 1 ? "s" : ""}{" "}
              {detail.counts.selected > 1 ? "seront enregistrées" : "sera enregistrée"} comme membre{detail.counts.selected > 1 ? "s" : ""}. Une formule et une date de fin donnent un abonnement repris de votre ancien fichier, sans paiement ; les autres lignes restent sans abonnement.
            </p>
            <ul className="list-disc space-y-1 pl-5 text-sm">
              <li>L’import est traité par groupes, dans l’ordre du fichier.</li>
              {detail.freePlaces.freePlaces !== null && detail.counts.selected > detail.freePlaces.freePlaces ? (
                <li className="font-medium text-warning-foreground">
                  {detail.freePlaces.freePlaces === 0
                    ? "Il ne reste aucune place : aucune ligne ne sera enregistrée et toutes resteront en attente."
                    : detail.freePlaces.freePlaces === 1
                      ? "Il reste 1 place : la première ligne du fichier sera enregistrée et les autres resteront en attente."
                      : `Il reste ${detail.freePlaces.freePlaces} places : les ${detail.freePlaces.freePlaces} premières lignes du fichier seront enregistrées et les autres resteront en attente.`}
                </li>
              ) : (
                <li>Si la limite de membres est atteinte en cours d’import, les lignes restantes resteront en attente.</li>
              )}
              <li>Les lignes en double ou invalides seront refusées et pourront être téléchargées en CSV.</li>
              <li>Cette confirmation ne peut pas être annulée ; une actualisation ne relance pas l’import.</li>
            </ul>
            {importError ? (
              <div role="alert" className="rounded-xl border border-danger/30 bg-danger/10 p-3 text-sm text-danger-foreground">
                {importError}
              </div>
            ) : null}
            <DialogActions>
              <Button
                className="min-h-11"
                disabled={busy}
                onClick={() => {
                  setImportOpen(false);
                  setImportError(null);
                }}
                size="operational"
                type="button"
                variant="outline"
              >
                Retour
              </Button>
              <Button
                className="min-h-11"
                disabled={busy}
                onClick={() => void confirmImport()}
                size="operational"
                type="button"
              >
                {busy ? "Import en cours…" : "Confirmer l’import"}
              </Button>
            </DialogActions>
          </div>
        </DialogContent>
      </Dialog>

      <Dialog open={cancelOpen} onOpenChange={(open) => { if (!open && !busy) { setCancelOpen(false); setCancelError(null); } }}>
        <DialogContent className="sm:max-w-md" lang="fr-MA">
          <DialogHeader
            title={detail.prepared ? "Refuser cet import ?" : "Annuler cet import ?"}
            description={detail.siteName}
          />
          <div className="mt-2 space-y-4">
            <ul className="list-disc space-y-1 pl-5 text-sm">
              <li>Le brouillon et toutes ses lignes seront supprimés immédiatement.</li>
              <li>Aucun membre ne sera enregistré.</li>
              <li>L’historique gardera seulement le nombre de lignes, sans nom, téléphone ni e-mail.</li>
            </ul>
            {cancelError ? (
              <div role="alert" className="rounded-xl border border-danger/30 bg-danger/10 p-3 text-sm text-danger-foreground">
                {cancelError}
              </div>
            ) : null}
            <DialogActions>
              <Button
                className="min-h-11"
                disabled={busy}
                onClick={() => {
                  setCancelOpen(false);
                  setCancelError(null);
                }}
                size="operational"
                type="button"
                variant="outline"
              >
                Garder le brouillon
              </Button>
              <Button
                className="min-h-11"
                disabled={busy}
                onClick={() => void cancelDraft()}
                size="operational"
                type="button"
                variant="destructive"
              >
                {busy ? "Annulation…" : detail.prepared ? "Confirmer le refus" : "Confirmer l’annulation"}
              </Button>
            </DialogActions>
          </div>
        </DialogContent>
      </Dialog>
    </div>
  );
}
