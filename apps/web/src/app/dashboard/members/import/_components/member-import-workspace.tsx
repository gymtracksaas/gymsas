"use client";

import { useCallback, useEffect, useId, useMemo, useRef, useState, type ChangeEvent } from "react";
import { AlertCircle, CheckCircle2, Download, FileSpreadsheet, Info, Upload } from "lucide-react";

import { GymtrackWhatsappContact } from "@/components/gymtrack-whatsapp-contact";
import { PRIMARY_ACTION_CLASS, SECONDARY_ACTION_CLASS } from "@/components/actions";
import { StatusMessage, StatusPill } from "@/components/status";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Label } from "@/components/ui/label";
import { NativeSelect } from "@/components/ui/select";
import { resolveGymtrackWhatsappContact } from "@/lib/gymtrack-contact";
import { formatSiteDateTime, MOROCCO_TIME_ZONE } from "@/lib/format";
import {
  buildMappedPreviewRows,
  hasRequiredNameMapping,
  IMPORT_CELL_ERROR_LABELS,
  IMPORT_FIELD_LABELS,
  IMPORT_TARGET_FIELDS,
  importDraftErrorCode,
  importDraftErrorMessage,
  importErrorMessage,
  validateImportDraftCreated,
  validateImportDraftList,
  validateImportInspectResponse,
  type ImportDraftList,
  type ImportTargetField,
  type MemberImportInspectResult,
  type MemberImportResult,
} from "../contracts";
import { MemberImportDraftWorkspace } from "./member-import-draft-workspace";
import { MemberImportResultWorkspace } from "./member-import-result-workspace";

interface SiteOption {
  id: string;
  name: string;
  timezone: string;
}

const MAX_CLIENT_BYTES = 5_242_880;

export function MemberImportWorkspace({
  initialDraftId,
  initialResultId,
  organizationId,
  organizationName,
  sites,
}: {
  initialDraftId: string | null;
  initialResultId: string | null;
  organizationId: string;
  organizationName: string;
  sites: SiteOption[];
}) {
  const siteSelectId = useId();
  const fileInputId = useId();
  const sheetSelectId = useId();
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const [siteId, setSiteId] = useState<string>(sites.length === 1 ? (sites[0]?.id ?? "") : "");
  const [selectedFile, setSelectedFile] = useState<File | null>(null);
  const [loading, setLoading] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [inspected, setInspected] = useState<MemberImportInspectResult | null>(null);
  const [mapping, setMapping] = useState<Array<ImportTargetField | null>>([]);
  const [activeDraftId, setActiveDraftId] = useState<string | null>(initialDraftId);
  const [activeResultId, setActiveResultId] = useState<string | null>(initialResultId);
  const [initialResult, setInitialResult] = useState<MemberImportResult | null>(null);
  const [draftList, setDraftList] = useState<ImportDraftList | null>(null);
  const [draftsLoading, setDraftsLoading] = useState(true);
  const [draftsError, setDraftsError] = useState<string | null>(null);
  const [draftNotice, setDraftNotice] = useState<string | null>(null);
  const [creatingDraft, setCreatingDraft] = useState(false);
  const [createError, setCreateError] = useState<string | null>(null);

  const livePreviewRows = useMemo(
    () => (inspected ? buildMappedPreviewRows(inspected.previewRows, mapping) : []),
    [inspected, mapping],
  );
  const nameMapped = useMemo(() => hasRequiredNameMapping(mapping), [mapping]);

  const xlsxTemplateHref = `/dashboard/members/import/template?organization=${encodeURIComponent(organizationId)}&format=xlsx`;
  const csvTemplateHref = `/dashboard/members/import/template?organization=${encodeURIComponent(organizationId)}&format=csv`;

  const fetchDrafts = useCallback(async () => {
    try {
      const query = new URLSearchParams({ organization: organizationId, pageSize: "25" });
      const response = await fetch(`/dashboard/members/import/drafts?${query}`, { cache: "no-store" });
      const payload: unknown = await response.json().catch(() => null);
      if (!response.ok) {
        setDraftsError(importDraftErrorMessage(importDraftErrorCode(payload)));
        setDraftList(null);
        return;
      }
      const parsed = validateImportDraftList(payload);
      if (!parsed) {
        setDraftsError(importDraftErrorMessage(undefined));
        setDraftList(null);
        return;
      }
      setDraftList(parsed);
    } catch {
      setDraftsError(importDraftErrorMessage(undefined));
      setDraftList(null);
    } finally {
      setDraftsLoading(false);
    }
  }, [organizationId]);

  useEffect(() => {
    if (activeDraftId || activeResultId) return;
    const timer = setTimeout(() => {
      void fetchDrafts();
    }, 0);
    return () => clearTimeout(timer);
  }, [activeDraftId, activeResultId, fetchDrafts]);

  function siteTimezone(targetSiteId: string): string {
    return sites.find((site) => site.id.toLowerCase() === targetSiteId.toLowerCase())?.timezone ?? MOROCCO_TIME_ZONE;
  }

  function openDraft(draftId: string) {
    setActiveDraftId(draftId);
    setActiveResultId(null);
    setInitialResult(null);
    setDraftNotice(null);
    const url = new URL(window.location.href);
    url.searchParams.delete("result");
    url.searchParams.set("draft", draftId);
    window.history.replaceState(null, "", `${url.pathname}${url.search}`);
  }

  function closeDraft(notice?: string) {
    setActiveDraftId(null);
    setActiveResultId(null);
    setInitialResult(null);
    if (notice) setDraftNotice(notice);
    const url = new URL(window.location.href);
    url.searchParams.delete("draft");
    url.searchParams.delete("result");
    window.history.replaceState(null, "", `${url.pathname}${url.search}`);
    setDraftsLoading(true);
    setDraftsError(null);
  }

  function openResult(draftId: string, result?: MemberImportResult) {
    setActiveDraftId(null);
    setActiveResultId(draftId);
    setInitialResult(result ?? null);
    setDraftNotice(null);
    const url = new URL(window.location.href);
    url.searchParams.delete("draft");
    url.searchParams.set("result", draftId);
    window.history.replaceState(null, "", `${url.pathname}${url.search}`);
  }

  function closeResult() {
    setActiveResultId(null);
    setInitialResult(null);
    const url = new URL(window.location.href);
    url.searchParams.delete("result");
    window.history.replaceState(null, "", `${url.pathname}${url.search}`);
    setDraftsLoading(true);
    setDraftsError(null);
  }

  async function createDraft() {
    if (!selectedFile || !siteId || !nameMapped) return;
    if (selectedFile.size === 0) {
      setCreateError(importErrorMessage("IMPORT_FILE_EMPTY"));
      return;
    }
    if (selectedFile.size > MAX_CLIENT_BYTES) {
      setCreateError(importErrorMessage("IMPORT_FILE_TOO_LARGE"));
      return;
    }
    setCreatingDraft(true);
    setCreateError(null);
    try {
      const query = new URLSearchParams({
        organization: organizationId,
        siteId,
        mapping: JSON.stringify(mapping),
      });
      if (inspected?.selectedSheet) query.set("sheet", inspected.selectedSheet);
      const response = await fetch(`/dashboard/members/import/drafts?${query}`, {
        method: "POST",
        headers: {
          "Content-Type": "application/octet-stream",
          "x-import-filename": encodeURIComponent(selectedFile.name),
        },
        body: selectedFile,
      });
      const payload: unknown = await response.json().catch(() => null);
      if (!response.ok) {
        setCreateError(importDraftErrorMessage(importDraftErrorCode(payload)));
        return;
      }
      const parsed = validateImportDraftCreated(payload);
      if (!parsed) {
        setCreateError(importDraftErrorMessage(undefined));
        return;
      }
      openDraft(parsed.id);
    } catch {
      setCreateError(importDraftErrorMessage(undefined));
    } finally {
      setCreatingDraft(false);
    }
  }

  async function inspectUpload(file: File, targetSiteId: string, sheet?: string) {
    if (!targetSiteId) {
      setErrorMessage("Choisissez d’abord le site dans lequel importer les membres.");
      return;
    }
    if (file.size === 0) {
      setErrorMessage(importErrorMessage("IMPORT_FILE_EMPTY"));
      setInspected(null);
      return;
    }
    if (file.size > MAX_CLIENT_BYTES) {
      setErrorMessage(importErrorMessage("IMPORT_FILE_TOO_LARGE"));
      setInspected(null);
      return;
    }

    setLoading(true);
    setErrorMessage(null);
    try {
      const query = new URLSearchParams({ organization: organizationId, siteId: targetSiteId });
      if (sheet) query.set("sheet", sheet);
      const response = await fetch(`/dashboard/members/import/inspect?${query}`, {
        method: "POST",
        headers: {
          "Content-Type": "application/octet-stream",
          "x-import-filename": encodeURIComponent(file.name),
        },
        body: file,
      });
      const payload: unknown = await response.json().catch(() => null);
      if (!response.ok) {
        const code = payload && typeof payload === "object" && "code" in payload && typeof payload.code === "string"
          ? payload.code
          : undefined;
        setErrorMessage(importErrorMessage(code));
        setInspected(null);
        setMapping([]);
        return;
      }
      const parsed = validateImportInspectResponse(payload);
      if (!parsed) {
        setErrorMessage(importErrorMessage(undefined));
        setInspected(null);
        setMapping([]);
        return;
      }
      setInspected(parsed);
      setMapping(parsed.suggestedMapping);
    } catch {
      setErrorMessage(importErrorMessage(undefined));
      setInspected(null);
      setMapping([]);
    } finally {
      setLoading(false);
    }
  }

  function handleFileChange(event: ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0] ?? null;
    setCreateError(null);
    setSelectedFile(file);
    if (file) {
      void inspectUpload(file, siteId);
    } else {
      setInspected(null);
      setMapping([]);
      setErrorMessage(null);
    }
  }

  function handleSiteChange(nextSiteId: string) {
    setCreateError(null);
    setSiteId(nextSiteId);
    if (selectedFile && nextSiteId) {
      void inspectUpload(selectedFile, nextSiteId, inspected?.selectedSheet);
    }
  }

  function handleSheetChange(nextSheet: string) {
    if (selectedFile && siteId && nextSheet) {
      void inspectUpload(selectedFile, siteId, nextSheet);
    }
  }

  function handleMappingChange(columnIndex: number, rawValue: string) {
    const nextField = rawValue === "" ? null : (rawValue as ImportTargetField);
    setCreateError(null);
    setMapping((prev) =>
      prev.map((current, idx) => {
        if (idx === columnIndex) return nextField;
        if (nextField !== null && current === nextField) return null;
        return current;
      }),
    );
  }

  if (activeResultId) {
    return (
      <MemberImportResultWorkspace
        key={activeResultId}
        draftId={activeResultId}
        initialResult={initialResult}
        onBack={closeResult}
        organizationId={organizationId}
        sites={sites}
      />
    );
  }

  if (activeDraftId) {
    return (
      <MemberImportDraftWorkspace
        draftId={activeDraftId}
        organizationId={organizationId}
        onBack={closeDraft}
        onImported={(result) => openResult(result.draftId, result)}
        sites={sites}
      />
    );
  }

  if (sites.length === 0) {
    return (
      <Card className="p-5">
        <p className="text-sm text-muted-foreground">
          Créez au moins un site avant d’importer un fichier de membres.
        </p>
      </Card>
    );
  }

  return (
    <div className="flex flex-col gap-6">
      {draftNotice ? <StatusMessage label="Import annulé" tone="positive">{draftNotice}</StatusMessage> : null}
      <Card className="flex flex-col gap-4 p-5">
        <div className="flex flex-col gap-1">
          <h2 className="text-base font-semibold text-foreground">1. Télécharger le modèle</h2>
          <p className="text-sm text-muted-foreground">
            Le modèle contient trois exemples fictifs et un onglet « Mode d’emploi ». Vous pouvez aussi importer votre propre fichier CSV, XLSX ou XLS.
          </p>
        </div>

        <div className="flex flex-col gap-3 sm:flex-row sm:flex-wrap sm:items-center">
          <a className={PRIMARY_ACTION_CLASS} href={xlsxTemplateHref} download>
            <Download aria-hidden="true" className="mr-2 size-4" />
            Télécharger le modèle
          </a>
          <a className={SECONDARY_ACTION_CLASS} href={csvTemplateHref} download>
            <FileSpreadsheet aria-hidden="true" className="mr-2 size-4" />
            Modèle CSV
          </a>
        </div>

        <div className="flex items-start gap-2.5 rounded-xl border border-border bg-muted/40 p-3.5 text-sm text-muted-foreground">
          <Info aria-hidden="true" className="mt-0.5 size-4 shrink-0 text-primary" />
          <div className="space-y-1.5">
            <p>Ce que donne chaque ligne :</p>
            <ul className="list-disc space-y-1 pl-4">
              <li>Sans formule et sans date : membre sans abonnement, 0 MAD à encaisser.</li>
              <li>Avec une formule active et une date de fin : membre couvert jusqu’à cette date, indiqué « Repris de votre ancien fichier », sans paiement ni montant à encaisser.</li>
              <li>Avec une formule mais sans date de fin : la formule n’est pas utilisée, le membre est importé sans abonnement.</li>
              <li>Avec une date de fin mais sans formule active unique : ligne à corriger, choisissez une formule ou retirez la date.</li>
            </ul>
          </div>
        </div>
      </Card>

      {draftList?.teamCanPrepare && resolveGymtrackWhatsappContact() ? (
        <Card className="flex flex-col gap-3 p-5">
          <h2 className="text-base font-semibold text-foreground">Notre équipe peut préparer votre fichier</h2>
          <GymtrackWhatsappContact
            context="member_import"
            gymName={organizationName}
            lead="C’est gratuit. Envoyez-nous votre liste ou vos photos sur WhatsApp, depuis le numéro enregistré pour votre salle. Vous vérifiez ensuite les lignes et vous confirmez vous-même l’import."
          />
        </Card>
      ) : null}

      <Card className="flex flex-col gap-4 p-5">
        <div className="flex flex-col gap-1">
          <h2 className="text-base font-semibold text-foreground">Brouillons en cours</h2>
          <p className="text-sm text-muted-foreground">
            Reprenez un fichier vérifié sans le renvoyer. Un brouillon non enregistré est supprimé automatiquement après 24 heures.
          </p>
        </div>

        {draftsLoading ? (
          <p aria-live="polite" className="text-sm text-muted-foreground">Chargement des brouillons…</p>
        ) : null}

        {draftsError ? (
          <div role="alert" className="flex flex-col items-start gap-2 rounded-xl border border-danger/30 bg-danger/10 p-3.5 text-sm text-danger-foreground">
            <span>{draftsError}</span>
            <Button
              className="min-h-11"
              onClick={() => {
                setDraftsLoading(true);
                setDraftsError(null);
                void fetchDrafts();
              }}
              size="operational"
              type="button"
              variant="outline"
            >
              Réessayer
            </Button>
          </div>
        ) : null}

        {!draftsLoading && !draftsError && draftList && draftList.items.length === 0 ? (
          <p className="text-sm text-muted-foreground">
            Aucun brouillon en cours. Choisissez un fichier ci-dessous pour vérifier vos lignes.
          </p>
        ) : null}

        {!draftsError && draftList && draftList.items.length > 0 ? (
          <ul className="flex flex-col gap-2">
            {draftList.items.map((draft) => (
              <li
                key={draft.id}
                className="flex flex-col gap-2 rounded-xl border border-border bg-background p-3.5 sm:flex-row sm:items-center sm:justify-between"
              >
                <div className="flex min-w-0 flex-col gap-1 text-sm">
                  <p className="flex flex-wrap items-center gap-2">
                    <span className="font-medium [overflow-wrap:anywhere]">{draft.siteName}</span>
                    {draft.prepared ? <StatusPill label="Préparé par GymTrack" tone="neutral" /> : null}
                    {draft.savedOnPurpose && !draft.prepared ? <StatusPill label="Enregistré" tone="positive" /> : null}
                  </p>
                  <p className="text-xs text-muted-foreground tabular-nums">
                    {draft.totalRows} ligne{draft.totalRows > 1 ? "s" : ""} · {draft.counts.ready} prête{draft.counts.ready > 1 ? "s" : ""} · {draft.counts.duplicate} doublon{draft.counts.duplicate > 1 ? "s" : ""} · {draft.counts.error} à corriger · {draft.counts.skipped} ignorée{draft.counts.skipped > 1 ? "s" : ""}
                  </p>
                  <p className="text-xs text-muted-foreground">
                    Suppression automatique le {formatSiteDateTime(draft.expiresAt, siteTimezone(draft.siteId))}
                  </p>
                </div>
                <Button className="min-h-11" onClick={() => openDraft(draft.id)} size="operational" type="button" variant="outline">
                  Reprendre
                </Button>
              </li>
            ))}
          </ul>
        ) : null}

        {draftList && draftList.hasMore ? (
          <p className="text-xs text-muted-foreground">
            {draftList.items.length} brouillons affichés sur {draftList.total}. Annulez ou terminez-en un pour voir les suivants.
          </p>
        ) : null}
      </Card>

      <Card className="flex flex-col gap-4 p-5">
        <div className="flex flex-col gap-1">
          <h2 className="text-base font-semibold text-foreground">2. Choisir le site et le fichier</h2>
          <p className="text-sm text-muted-foreground">
            Formats acceptés : CSV, XLSX et XLS. Limite : 5 Mo et 2 000 lignes. Le fichier est lu en mémoire pour l’aperçu ; la vérification complète crée un brouillon temporaire.
          </p>
        </div>

        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
          <div className="flex flex-col gap-2">
            <Label htmlFor={siteSelectId}>Site de destination</Label>
            <NativeSelect
              id={siteSelectId}
              value={siteId}
              onChange={(event) => handleSiteChange(event.target.value)}
            >
              <option value="">Choisir un site</option>
              {sites.map((site) => (
                <option key={site.id} value={site.id}>
                  {site.name}
                </option>
              ))}
            </NativeSelect>
          </div>

          <div className="flex flex-col gap-2">
            <Label htmlFor={fileInputId}>Fichier de membres</Label>
            <div className="flex items-center gap-2">
              <input
                ref={fileInputRef}
                id={fileInputId}
                type="file"
                accept=".csv,.xlsx,.xls,text/csv,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet,application/vnd.ms-excel"
                onChange={handleFileChange}
                className="block w-full min-h-11 rounded-xl border border-border bg-background px-3 py-2 text-sm text-foreground file:mr-3 file:rounded-full file:border-0 file:bg-muted file:px-3 file:py-1.5 file:text-xs file:font-medium file:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
              />
            </div>
          </div>
        </div>

        {loading ? (
          <div aria-live="polite" className="flex items-center gap-2 text-sm text-muted-foreground">
            <Upload aria-hidden="true" className="size-4 animate-pulse" />
            <span>Lecture sécurisée du fichier en cours…</span>
          </div>
        ) : null}

        {errorMessage ? (
          <div
            role="alert"
            className="flex items-start gap-2.5 rounded-xl border border-danger/30 bg-danger/10 p-3.5 text-sm text-danger-foreground"
          >
            <AlertCircle aria-hidden="true" className="mt-0.5 size-4 shrink-0" />
            <span>{errorMessage}</span>
          </div>
        ) : null}
      </Card>

      {inspected ? (
        <>
          {inspected.sheets.length > 1 ? (
            <Card className="flex flex-col gap-3 p-5">
              <div className="flex flex-col gap-1">
                <h2 className="text-base font-semibold text-foreground">3. Choisir la feuille du classeur</h2>
                <p className="text-sm text-muted-foreground">
                  Ce classeur contient {inspected.sheets.length} feuilles. Sélectionnez celle qui contient vos membres.
                </p>
              </div>
              <div className="max-w-sm">
                <Label htmlFor={sheetSelectId} className="sr-only">
                  Feuille à importer
                </Label>
                <NativeSelect
                  id={sheetSelectId}
                  value={inspected.selectedSheet}
                  onChange={(event) => handleSheetChange(event.target.value)}
                >
                  {inspected.sheets.map((sheetName) => (
                    <option key={sheetName} value={sheetName}>
                      {sheetName}
                    </option>
                  ))}
                </NativeSelect>
              </div>
            </Card>
          ) : null}

          <Card className="flex flex-col gap-4 p-5">
            <div className="flex flex-col gap-1">
              <h2 className="text-base font-semibold text-foreground">
                {inspected.sheets.length > 1 ? "4." : "3."} Associer les colonnes
              </h2>
              <p className="text-sm text-muted-foreground">
                GymTrack a reconnu automatiquement les colonnes habituelles. Vérifiez ou ajustez chaque correspondance.
              </p>
            </div>

            {!nameMapped ? (
              <div
                role="alert"
                className="flex items-start gap-2 rounded-xl border border-warning/30 bg-warning/10 p-3 text-sm text-warning-foreground"
              >
                <AlertCircle aria-hidden="true" className="mt-0.5 size-4 shrink-0" />
                <span>Associez la colonne « Nom complet » (ou « Prénom » et « Nom ») pour continuer.</span>
              </div>
            ) : null}

            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              {inspected.headers.map((header, idx) => {
                const sample = inspected.previewRows[0]?.cells[idx] ?? "";
                const selectId = `import-col-${idx}`;
                return (
                  <div
                    key={`${header}-${idx}`}
                    className="flex flex-col gap-2 rounded-xl border border-border bg-background p-3.5"
                  >
                    <div className="flex items-center justify-between gap-2">
                      <Label htmlFor={selectId} className="truncate font-medium text-foreground">
                        {header}
                      </Label>
                      {mapping[idx] ? (
                        <StatusPill tone="positive" label="Reconnu" />
                      ) : (
                        <StatusPill tone="neutral" label="Ignoré" />
                      )}
                    </div>
                    <p className="truncate text-xs text-muted-foreground">
                      Exemple : {sample || "—"}
                    </p>
                    <NativeSelect
                      id={selectId}
                      value={mapping[idx] ?? ""}
                      onChange={(event) => handleMappingChange(idx, event.target.value)}
                    >
                      <option value="">Ignorer cette colonne</option>
                      {IMPORT_TARGET_FIELDS.map((field) => (
                        <option key={field} value={field}>
                          {IMPORT_FIELD_LABELS[field]}
                        </option>
                      ))}
                    </NativeSelect>
                  </div>
                );
              })}
            </div>
          </Card>

          <Card className="flex flex-col gap-4 p-5">
            <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
              <div className="flex flex-col gap-1">
                <h2 className="text-base font-semibold text-foreground">
                  {inspected.sheets.length > 1 ? "5." : "4."} Aperçu des premières lignes
                </h2>
                <p className="text-sm text-muted-foreground">
                  {inspected.totalRows} ligne{inspected.totalRows > 1 ? "s" : ""} détectée{inspected.totalRows > 1 ? "s" : ""} ({inspected.fileType.toUpperCase()})
                  {inspected.skippedEmptyRows > 0
                    ? ` · ${inspected.skippedEmptyRows} ligne${inspected.skippedEmptyRows > 1 ? "s" : ""} vide${inspected.skippedEmptyRows > 1 ? "s" : ""} ignorée${inspected.skippedEmptyRows > 1 ? "s" : ""}`
                    : ""}
                  . Affichage des {livePreviewRows.length} premières.
                </p>
              </div>
              {inspected.formulaCellCount > 0 ? (
                <StatusPill
                  tone="caution"
                  label={`${inspected.formulaCellCount} formule${inspected.formulaCellCount > 1 ? "s" : ""} non exécutée${inspected.formulaCellCount > 1 ? "s" : ""}`}
                />
              ) : null}
            </div>

            <div className="hidden overflow-x-auto sm:block">
              <table className="w-full border-collapse text-left text-sm">
                <thead>
                  <tr className="border-b border-border text-xs uppercase tracking-wide text-muted-foreground">
                    <th className="py-2 pr-3 font-medium">Ligne</th>
                    <th className="py-2 pr-3 font-medium">Nom complet</th>
                    <th className="py-2 pr-3 font-medium">Téléphone</th>
                    <th className="py-2 pr-3 font-medium">E-mail</th>
                    <th className="py-2 pr-3 font-medium">Formule</th>
                    <th className="py-2 pr-3 font-medium">Date de fin</th>
                    <th className="py-2 font-medium">État</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-border">
                  {livePreviewRows.map((row) => (
                    <tr key={row.rowNumber}>
                      <td className="py-2.5 pr-3 text-muted-foreground">{row.rowNumber}</td>
                      <td className="py-2.5 pr-3 font-medium text-foreground">{row.normalized.fullName ?? "—"}</td>
                      <td className="py-2.5 pr-3 font-mono text-xs text-foreground">{row.normalized.phone ?? "—"}</td>
                      <td className="py-2.5 pr-3 text-foreground">{row.normalized.email ?? "—"}</td>
                      <td className="py-2.5 pr-3 text-foreground">{row.normalized.planName ?? "—"}</td>
                      <td className="py-2.5 pr-3 font-mono text-xs text-foreground">{row.normalized.endDate ?? "—"}</td>
                      <td className="py-2.5">
                        {row.errors.length === 0 ? (
                          <StatusPill tone="positive" label="Lisible" />
                        ) : (
                          <div className="flex flex-wrap gap-1">
                            {row.errors.map((err, i) => (
                              <StatusPill key={`${err.field}-${i}`} tone="critical" label={IMPORT_CELL_ERROR_LABELS[err.code]} />
                            ))}
                          </div>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>

            <div className="flex flex-col gap-3 sm:hidden">
              {livePreviewRows.map((row) => (
                <div
                  key={row.rowNumber}
                  className="flex flex-col gap-1.5 rounded-xl border border-border bg-background p-3.5 text-sm"
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-medium text-foreground">
                      Ligne {row.rowNumber} · {row.normalized.fullName ?? "Nom manquant"}
                    </span>
                    {row.errors.length === 0 ? (
                      <StatusPill tone="positive" label="Lisible" />
                    ) : (
                      <StatusPill tone="critical" label="À corriger" />
                    )}
                  </div>
                  <div className="grid grid-cols-1 gap-1 text-xs text-muted-foreground">
                    <span>Téléphone : {row.normalized.phone ?? "—"}</span>
                    <span>E-mail : {row.normalized.email ?? "—"}</span>
                    <span>Formule : {row.normalized.planName ?? "—"}</span>
                    <span>Date de fin : {row.normalized.endDate ?? "—"}</span>
                  </div>
                  {row.errors.length > 0 ? (
                    <div className="flex flex-wrap gap-1 pt-1">
                      {row.errors.map((err, i) => (
                        <StatusPill key={`${err.field}-${i}`} tone="critical" label={IMPORT_CELL_ERROR_LABELS[err.code]} />
                      ))}
                    </div>
                  ) : null}
                </div>
              ))}
            </div>

            <div className="flex items-start gap-2.5 rounded-xl border border-border bg-muted/40 p-3.5 text-sm text-muted-foreground">
              <CheckCircle2 aria-hidden="true" className="mt-0.5 size-4 shrink-0 text-primary" />
              <p>
                Aucun membre n’est enregistré à cette étape. Vos colonnes et vos premières lignes sont prêtes pour la vérification complète des doublons et la confirmation d’import.
              </p>
            </div>
          </Card>

          <Card className="flex flex-col gap-4 p-5">
            <div className="flex flex-col gap-1">
              <h2 className="text-base font-semibold text-foreground">
                {inspected.sheets.length > 1 ? "6." : "5."} Vérifier et corriger les lignes
              </h2>
              <p className="text-sm text-muted-foreground">
                GymTrack vérifie chaque ligne en groupes : erreurs de format, doublons dans le fichier et membres déjà enregistrés. Un brouillon privé est créé, puis supprimé après 24 heures (7 jours si vous l’enregistrez). Vous pourrez corriger, ignorer ou choisir les lignes avant l’import.
              </p>
            </div>

            {createError ? (
              <div role="alert" className="flex items-start gap-2.5 rounded-xl border border-danger/30 bg-danger/10 p-3.5 text-sm text-danger-foreground">
                <AlertCircle aria-hidden="true" className="mt-0.5 size-4 shrink-0" />
                <span>{createError}</span>
              </div>
            ) : null}

            <div>
              <Button
                className="min-h-11"
                disabled={!selectedFile || !siteId || !nameMapped || creatingDraft}
                onClick={() => void createDraft()}
                size="operational"
                type="button"
              >
                {creatingDraft ? "Vérification des lignes en cours…" : "Vérifier les lignes"}
              </Button>
            </div>
          </Card>
        </>
      ) : null}
    </div>
  );
}
