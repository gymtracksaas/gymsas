"use client";

import { useId, useState, type FormEvent } from "react";
import { Check, Pencil, RotateCcw, X } from "lucide-react";

import { StatusPill } from "@/components/status";
import { Button } from "@/components/ui/button";
import { FieldLabel, operationalFieldClass } from "@/components/ui/field";
import { formatSiteDate } from "@/lib/format";
import {
  IMPORT_DRAFT_ROW_STATE_LABELS,
  importDraftRowErrorLabel,
  type ImportDraftDuplicateMatch,
  type ImportDraftRow,
  type ImportDraftRowPatch,
  type ImportDraftRowState,
} from "../contracts";

const STATE_TONES: Record<ImportDraftRowState, "positive" | "caution" | "critical" | "neutral"> = {
  ready: "positive",
  duplicate: "caution",
  error: "critical",
  skipped: "neutral",
};

function MatchCard({ match }: { match: ImportDraftDuplicateMatch }) {
  if (match.kind === "member") {
    return (
      <div className="flex flex-col gap-1 rounded-xl border border-border bg-muted/30 p-3 text-sm">
        <p className="text-xs font-medium text-muted-foreground">Membre existant</p>
        <p className="font-medium [overflow-wrap:anywhere]">
          {match.fullName} <span className="font-normal text-muted-foreground tabular-nums">{match.memberCode}</span>
        </p>
        <p className="text-muted-foreground [overflow-wrap:anywhere]">{match.siteName}</p>
        <div className="flex flex-wrap gap-1.5">
          {match.samePhone ? <StatusPill label="Même téléphone" tone="caution" /> : null}
          {match.sameName ? <StatusPill label="Nom très proche" tone="caution" /> : null}
          {match.archived ? <StatusPill label="Archivé" tone="neutral" /> : null}
        </div>
        <p className="tabular-nums text-muted-foreground">
          {match.membershipEndDate === null
            ? "Aucun abonnement"
            : `Fin de l’abonnement : ${formatSiteDate(match.membershipEndDate)}`}
        </p>
      </div>
    );
  }
  return (
    <div className="flex flex-col gap-1 rounded-xl border border-border bg-muted/30 p-3 text-sm">
      <p className="text-xs font-medium text-muted-foreground">Ligne {match.rowNumber} du fichier</p>
      <p className="font-medium [overflow-wrap:anywhere]">{match.fullName ?? "Nom manquant"}</p>
      <p className="font-mono text-xs text-muted-foreground">{match.phone ?? "Sans téléphone"}</p>
      <div className="flex flex-wrap gap-1.5">
        {match.samePhone ? <StatusPill label="Même téléphone" tone="caution" /> : null}
        {match.sameName ? <StatusPill label="Nom très proche" tone="caution" /> : null}
      </div>
    </div>
  );
}

export function MemberImportDraftRowCard({
  row,
  busy,
  onPatch,
  onToggleSelected,
}: {
  row: ImportDraftRow;
  busy: boolean;
  onPatch: (rowNumber: number, patch: ImportDraftRowPatch, notice: string) => Promise<boolean>;
  onToggleSelected: (rowNumber: number, selected: boolean) => Promise<void>;
}) {
  const fieldId = useId();
  const [editing, setEditing] = useState(false);
  const [fullName, setFullName] = useState(row.fullName ?? "");
  const [phone, setPhone] = useState(row.phone ?? "");
  const [email, setEmail] = useState(row.email ?? "");
  const [planName, setPlanName] = useState(row.planName ?? "");
  const [endDate, setEndDate] = useState(row.endDate ?? "");

  function openEdit() {
    setFullName(row.fullName ?? "");
    setPhone(row.phone ?? "");
    setEmail(row.email ?? "");
    setPlanName(row.planName ?? "");
    setEndDate(row.endDate ?? "");
    setEditing(true);
  }

  async function submitCorrection(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const ok = await onPatch(
      row.rowNumber,
      {
        fullName: fullName.trim() === "" ? null : fullName,
        phone: phone.trim() === "" ? null : phone,
        email: email.trim() === "" ? null : email,
        planName: planName.trim() === "" ? null : planName,
        endDate: endDate.trim() === "" ? null : endDate,
      },
      `Ligne ${row.rowNumber} corrigée et vérifiée.`,
    );
    if (ok) setEditing(false);
  }

  const skipped = row.state === "skipped";
  const checkboxId = `${fieldId}-selected`;

  return (
    <li className="flex flex-col gap-3 rounded-2xl border border-border bg-card p-4">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="flex items-center gap-3">
          {row.state === "ready" ? (
            <input
              id={checkboxId}
              aria-label={`Sélectionner la ligne ${row.rowNumber} pour l’import`}
              checked={row.selected}
              className="size-5 shrink-0 accent-primary disabled:opacity-50"
              disabled={busy}
              onChange={(event) => void onToggleSelected(row.rowNumber, event.target.checked)}
              type="checkbox"
            />
          ) : null}
          <div className="flex flex-wrap items-center gap-2">
            <span className="text-sm font-semibold tabular-nums">Ligne {row.rowNumber}</span>
            <StatusPill label={IMPORT_DRAFT_ROW_STATE_LABELS[row.state]} tone={STATE_TONES[row.state]} />
            {row.wasCorrected ? <StatusPill label="Corrigée" tone="info" /> : null}
          </div>
        </div>
        <div className="flex flex-wrap gap-2">
          {!skipped ? (
            <Button
              className="min-h-11"
              disabled={busy}
              onClick={() => (editing ? setEditing(false) : openEdit())}
              size="operational"
              type="button"
              variant="outline"
            >
              {editing ? <X aria-hidden="true" /> : <Pencil aria-hidden="true" />}
              {editing ? "Fermer" : "Corriger"}
            </Button>
          ) : null}
          <Button
            className="min-h-11"
            disabled={busy}
            onClick={() => void onPatch(
              row.rowNumber,
              { skipped: !skipped },
              skipped ? `Ligne ${row.rowNumber} rétablie.` : `Ligne ${row.rowNumber} ignorée pour l’import.`,
            )}
            size="operational"
            type="button"
            variant="outline"
          >
            {skipped ? <RotateCcw aria-hidden="true" /> : <Check aria-hidden="true" />}
            {skipped ? "Rétablir" : "Ignorer"}
          </Button>
        </div>
      </div>

      {row.errorCodes.length > 0 ? (
        <div role="alert" className="flex flex-wrap gap-1.5 rounded-xl border border-danger/30 bg-danger/10 p-3">
          {row.errorCodes.map((error, index) => (
            <StatusPill key={`${error.field}-${error.code}-${index}`} label={importDraftRowErrorLabel(error)} tone="critical" />
          ))}
        </div>
      ) : null}

      {row.duplicateMatches.length > 0 ? (
        <div className="flex flex-col gap-2">
          <p className="text-xs font-medium text-muted-foreground">À comparer avant de choisir</p>
          <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
            {row.duplicateMatches.map((match) => (
              <MatchCard
                key={match.kind === "member" ? `member-${match.id}` : `row-${match.rowNumber}`}
                match={match}
              />
            ))}
          </div>
        </div>
      ) : null}

      {editing ? (
        <form aria-busy={busy} className="grid grid-cols-1 gap-3 rounded-xl border border-border bg-muted/20 p-3 sm:grid-cols-2" onSubmit={submitCorrection}>
          <div className="flex flex-col gap-1.5">
            <FieldLabel htmlFor={`${fieldId}-name`}>Nom complet</FieldLabel>
            <input
              id={`${fieldId}-name`}
              className={operationalFieldClass}
              disabled={busy}
              maxLength={200}
              onChange={(event) => setFullName(event.target.value)}
              value={fullName}
            />
          </div>
          <div className="flex flex-col gap-1.5">
            <FieldLabel htmlFor={`${fieldId}-phone`}>Téléphone</FieldLabel>
            <input
              id={`${fieldId}-phone`}
              autoComplete="off"
              className={operationalFieldClass}
              disabled={busy}
              inputMode="tel"
              maxLength={30}
              onChange={(event) => setPhone(event.target.value)}
              value={phone}
            />
          </div>
          <div className="flex flex-col gap-1.5">
            <FieldLabel htmlFor={`${fieldId}-email`}>E-mail</FieldLabel>
            <input
              id={`${fieldId}-email`}
              autoComplete="off"
              className={operationalFieldClass}
              disabled={busy}
              inputMode="email"
              maxLength={255}
              onChange={(event) => setEmail(event.target.value)}
              type="email"
              value={email}
            />
          </div>
          <div className="flex flex-col gap-1.5">
            <FieldLabel htmlFor={`${fieldId}-plan`}>Formule</FieldLabel>
            <input
              id={`${fieldId}-plan`}
              autoComplete="off"
              className={operationalFieldClass}
              disabled={busy}
              maxLength={150}
              onChange={(event) => setPlanName(event.target.value)}
              value={planName}
            />
          </div>
          <div className="flex flex-col gap-1.5">
            <FieldLabel htmlFor={`${fieldId}-end`}>Date de fin (AAAA-MM-JJ)</FieldLabel>
            <input
              id={`${fieldId}-end`}
              className={operationalFieldClass}
              disabled={busy}
              inputMode="numeric"
              maxLength={10}
              onChange={(event) => setEndDate(event.target.value)}
              placeholder="2027-03-15"
              value={endDate}
            />
          </div>
          <div className="flex flex-col gap-2 sm:col-span-2 sm:flex-row sm:justify-end">
            <Button
              className="min-h-11"
              disabled={busy}
              onClick={() => setEditing(false)}
              size="operational"
              type="button"
              variant="outline"
            >
              Annuler
            </Button>
            <Button className="min-h-11" disabled={busy} size="operational" type="submit">
              {busy ? "Vérification…" : "Enregistrer et vérifier"}
            </Button>
          </div>
        </form>
      ) : (
        <dl className="grid grid-cols-1 gap-1.5 text-sm sm:grid-cols-2">
          <div className="flex flex-col">
            <dt className="text-xs text-muted-foreground">Nom complet</dt>
            <dd className="font-medium [overflow-wrap:anywhere]">{row.fullName ?? "—"}</dd>
          </div>
          <div className="flex flex-col">
            <dt className="text-xs text-muted-foreground">Téléphone</dt>
            <dd className="font-mono text-xs [overflow-wrap:anywhere]">{row.phone ?? "—"}</dd>
          </div>
          <div className="flex flex-col">
            <dt className="text-xs text-muted-foreground">E-mail</dt>
            <dd className="[overflow-wrap:anywhere]">{row.email ?? "—"}</dd>
          </div>
          <div className="flex flex-col">
            <dt className="text-xs text-muted-foreground">Formule</dt>
            <dd className="[overflow-wrap:anywhere]">{row.planName ?? "—"}</dd>
          </div>
          <div className="flex flex-col">
            <dt className="text-xs text-muted-foreground">Date de fin</dt>
            <dd className="font-mono text-xs tabular-nums">{row.endDate ? formatSiteDate(row.endDate) : "—"}</dd>
          </div>
        </dl>
      )}
    </li>
  );
}
