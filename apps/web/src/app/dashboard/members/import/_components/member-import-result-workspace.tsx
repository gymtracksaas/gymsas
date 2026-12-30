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
  validateMemberImportResult,
  type MemberImportResult,
} from "../contracts";

const protectionLabels: Record<string, string> = {
  archive: "Archivage", move: "Transfert", payment: "Paiement",
  message: "Message envoyé", group: "Action groupée", edit: "Fiche ou abonnement modifié",
};

interface SiteOption {
  id: string;
  name: string;
  timezone: string;
}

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

  const loadResult = useCallback(async (signal?: AbortSignal, after?: number) => {
    const requestId = ++requestRef.current;
    setLoading(true);
    setErrorCode(null);
    try {
      const response = await fetch(
        `/dashboard/members/import/drafts/${draftId}/result?organization=${encodeURIComponent(organizationId)}${after === undefined ? "" : `&undoAfter=${after}`}`,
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

  async function refreshResult(after?: number) {
    setBusyAction("refresh");
    setActionError(null);
    try {
      await loadResult(undefined, after);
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
  const busy = busyAction !== null;
  const refusalLink = `/dashboard/members/import/drafts/${draftId}/refused.csv?organization=${encodeURIComponent(organizationId)}`;
  const importedLabel = `${result.counts.imported} ${plural(result.counts.imported, "membre")} enregistré${result.counts.imported > 1 ? "s" : ""}`;
  const refusedLabel = `${result.counts.refused} ${plural(result.counts.refused, "ligne")} refusée${result.counts.refused > 1 ? "s" : ""}`;

  return (
    <div className="flex flex-col gap-5" aria-busy={busy}>
      <div className="flex flex-wrap items-center justify-between gap-3">
        <Button className="min-h-11" disabled={busy} onClick={() => onBack()} size="operational" type="button" variant="outline">
          <ArrowLeft aria-hidden="true" />
          Retour à l’import
        </Button>
        <StatusPill
          label={result.status === "imported"
            ? "Import terminé"
            : result.running
              ? "Import en cours"
              : result.blockedReason
                ? "Import en pause"
                : "Import à continuer"}
          tone={result.status === "imported" ? "positive" : result.blockedReason ? "caution" : "info"}
        />
      </div>

      {actionError ? <StatusMessage label="Attention" tone="critical">{actionError}</StatusMessage> : null}
      {result.status === "imported" ? (
        <StatusMessage label="Import terminé" tone="positive">
          {importedLabel}{result.counts.refused > 0 ? `, ${refusedLabel}` : ""}.
        </StatusMessage>
      ) : null}
      {blocked ? <StatusMessage label="Import en pause" tone="caution">{blocked}</StatusMessage> : null}
      {result.running ? (
        <StatusMessage label="Import en cours" tone="neutral">
          Les membres sont enregistrés par groupes. Utilisez Actualiser pour voir les derniers chiffres.
        </StatusMessage>
      ) : null}

      <Card className="flex flex-col gap-4 p-5">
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

        {result.undoUntil ? (
          <section aria-label="Annulation de l’import" className="grid min-w-0 gap-3 text-sm" aria-busy={busy}>
            <p>Limite d’annulation : <time dateTime={result.undoUntil}>{formatSiteDateTime(result.undoUntil, siteTimezone)}</time></p>
            <p>Un fichier déjà téléchargé ne peut pas être récupéré.</p>
            {result.undoPreview ? (
              <div role="status" className="grid gap-2">
                {result.undoPreview.rows.length === 0 ? <p>Aucun membre à afficher ou délai dépassé.</p> : (
                  <ul className="grid gap-2">
                    {result.undoPreview.rows.map((row) => (
                      <li key={row.line} className="border-b pb-2 [overflow-wrap:anywhere]">
                        <strong>{row.memberName}</strong> · {formatSiteDateTime(row.savedAt, siteTimezone)}
                        <p>{row.protection ? `Conservé · ${protectionLabels[row.protection]}` : "Retrait possible après vérification"}</p>
                      </li>
                    ))}
                  </ul>
                )}
              </div>
            ) : null}
            {result.undoPreview?.more ? (
              <Button type="button" variant="outline" disabled={busy}
                onClick={() => void refreshResult(result.undoPreview?.rows.at(-1)?.line)}>Suite de l’aperçu</Button>
            ) : null}
            <Button type="button" variant="outline" disabled={busy} onClick={() => void refreshResult(0)}>
              {busy ? "Chargement…" : result.undoPreview ? "Revoir depuis le début" : "Aperçu de l’annulation"}
            </Button>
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
