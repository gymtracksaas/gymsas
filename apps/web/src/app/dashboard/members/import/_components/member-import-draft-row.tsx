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

type UnreadableField = "phone" | "email" | "endDate";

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
  const [phone, setPhone] = useState(row.phone ?? row.unreadablePhone ?? "");
  const [email, setEmail] = useState(row.email ?? row.unreadableEmail ?? "");
  const [planName, setPlanName] = useState(row.planName ?? "");
  const [endDate, setEndDate] = useState(row.endDate ?? row.unreadableEndDate ?? "");
  const [initial, setInitial] = useState({
    fullName: row.fullName ?? "",
    phone: row.phone ?? row.unreadablePhone ?? "",
    email: row.email ?? row.unreadableEmail ?? "",
    planName: row.planName ?? "",
    endDate: row.endDate ?? row.unreadableEndDate ?? "",
  });
  const [cleared, setCleared] = useState<Record<UnreadableField, boolean>>({
    phone: false,
    email: false,
    endDate: false,
  });
  const [formError, setFormError] = useState<string | null>(null);

  function openEdit() {
    const nextInitial = {
      fullName: row.fullName ?? "",
      phone: row.phone ?? row.unreadablePhone ?? "",
      email: row.email ?? row.unreadableEmail ?? "",
      planName: row.planName ?? "",
      endDate: row.endDate ?? row.unreadableEndDate ?? "",
    };
    setInitial(nextInitial);
    setFullName(nextInitial.fullName);
    setPhone(nextInitial.phone);
    setEmail(nextInitial.email);
    setPlanName(nextInitial.planName);
    setEndDate(nextInitial.endDate);
    setCleared({ phone: false, email: false, endDate: false });
    setFormError(null);
    setEditing(true);
  }

  function clearUnreadable(field: UnreadableField) {
    if (field === "phone") setPhone("");
    else if (field === "email") setEmail("");
    else setEndDate("");
    setCleared((current) => ({ ...current, [field]: true }));
    setFormError(null);
  }

  function restoreUnreadable(field: UnreadableField) {
    if (field === "phone") setPhone(initial.phone);
    else if (field === "email") setEmail(initial.email);
    else setEndDate(initial.endDate);
    setCleared((current) => ({ ...current, [field]: false }));
    setFormError(null);
  }

  async function submitCorrection(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setFormError(null);
    const unreadable = {
      phone: row.unreadablePhone !== null,
      email: row.unreadableEmail !== null,
      endDate: row.unreadableEndDate !== null,
    };
    for (const field of ["phone", "email", "endDate"] as const) {
      const value = field === "phone" ? phone : field === "email" ? email : endDate;
      if (unreadable[field] && !cleared[field] && value.trim() === "") {
        setFormError("Utilisez le bouton d’effacement pour retirer une valeur d’origine illisible.");
        return;
      }
    }
    const patch: ImportDraftRowPatch = {};
    if (fullName !== initial.fullName) patch.fullName = fullName.trim() === "" ? null : fullName;
    if (cleared.phone) patch.phone = null;
    else if (phone !== initial.phone) patch.phone = phone.trim() === "" ? null : phone;
    if (cleared.email) patch.email = null;
    else if (email !== initial.email) patch.email = email.trim() === "" ? null : email;
    if (planName !== initial.planName) patch.planName = planName.trim() === "" ? null : planName;
    if (cleared.endDate) patch.endDate = null;
    else if (endDate !== initial.endDate) patch.endDate = endDate.trim() === "" ? null : endDate;
    if (Object.keys(patch).length === 0) {
      setEditing(false);
      return;
    }
    const ok = await onPatch(
      row.rowNumber,
      patch,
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
        <form aria-busy={busy} className="grid grid-cols-1 gap-3 rounded-xl border border-border bg-muted/20 p-3 sm:grid-cols-2" noValidate onSubmit={submitCorrection}>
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
            {row.unreadablePhone !== null ? (
              <p className="text-xs text-danger-foreground [overflow-wrap:anywhere]">
                Valeur d’origine illisible : {row.unreadablePhone}
              </p>
            ) : null}
            <input
              id={`${fieldId}-phone`}
              autoComplete="off"
              className={operationalFieldClass}
              disabled={busy}
              inputMode="tel"
              maxLength={30}
              onChange={(event) => {
                setPhone(event.target.value);
                if (event.target.value !== "") setCleared((current) => ({ ...current, phone: false }));
              }}
              value={phone}
            />
            {row.unreadablePhone !== null ? (
              cleared.phone && phone.trim() === "" ? (
                <Button className="min-h-11 self-start" disabled={busy} onClick={() => restoreUnreadable("phone")} size="operational" type="button" variant="outline">
                  Rétablir la valeur illisible
                </Button>
              ) : (
                <Button className="min-h-11 self-start" disabled={busy} onClick={() => clearUnreadable("phone")} size="operational" type="button" variant="outline">
                  Effacer le téléphone illisible
                </Button>
              )
            ) : null}
          </div>
          <div className="flex flex-col gap-1.5">
            <FieldLabel htmlFor={`${fieldId}-email`}>E-mail</FieldLabel>
            {row.unreadableEmail !== null ? (
              <p className="text-xs text-danger-foreground [overflow-wrap:anywhere]">
                Valeur d’origine illisible : {row.unreadableEmail}
              </p>
            ) : null}
            <input
              id={`${fieldId}-email`}
              autoComplete="off"
              className={operationalFieldClass}
              disabled={busy}
              inputMode="email"
              maxLength={255}
              onChange={(event) => {
                setEmail(event.target.value);
                if (event.target.value !== "") setCleared((current) => ({ ...current, email: false }));
              }}
              type="email"
              value={email}
            />
            {row.unreadableEmail !== null ? (
              cleared.email && email.trim() === "" ? (
                <Button className="min-h-11 self-start" disabled={busy} onClick={() => restoreUnreadable("email")} size="operational" type="button" variant="outline">
                  Rétablir la valeur illisible
                </Button>
              ) : (
                <Button className="min-h-11 self-start" disabled={busy} onClick={() => clearUnreadable("email")} size="operational" type="button" variant="outline">
                  Effacer l’e-mail illisible
                </Button>
              )
            ) : null}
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
            {row.unreadableEndDate !== null ? (
              <p className="text-xs text-danger-foreground [overflow-wrap:anywhere]">
                Valeur d’origine illisible : {row.unreadableEndDate}
              </p>
            ) : null}
            <input
              id={`${fieldId}-end`}
              className={operationalFieldClass}
              disabled={busy}
              inputMode="numeric"
              maxLength={10}
              onChange={(event) => {
                setEndDate(event.target.value);
                if (event.target.value !== "") setCleared((current) => ({ ...current, endDate: false }));
              }}
              placeholder="2027-03-15"
              value={endDate}
            />
            {row.unreadableEndDate !== null ? (
              cleared.endDate && endDate.trim() === "" ? (
                <Button className="min-h-11 self-start" disabled={busy} onClick={() => restoreUnreadable("endDate")} size="operational" type="button" variant="outline">
                  Rétablir la valeur illisible
                </Button>
              ) : (
                <Button className="min-h-11 self-start" disabled={busy} onClick={() => clearUnreadable("endDate")} size="operational" type="button" variant="outline">
                  Effacer la date illisible
                </Button>
              )
            ) : null}
          </div>
          {formError ? (
            <p className="text-sm text-danger-foreground sm:col-span-2" role="alert">{formError}</p>
          ) : null}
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
            <dd className="font-mono text-xs [overflow-wrap:anywhere]">
              {row.phone ?? row.unreadablePhone ?? "—"}
              {row.phone === null && row.unreadablePhone !== null ? (
                <span className="ml-2 font-sans text-danger-foreground">Valeur d’origine illisible</span>
              ) : null}
            </dd>
          </div>
          <div className="flex flex-col">
            <dt className="text-xs text-muted-foreground">E-mail</dt>
            <dd className="[overflow-wrap:anywhere]">
              {row.email ?? row.unreadableEmail ?? "—"}
              {row.email === null && row.unreadableEmail !== null ? (
                <span className="ml-2 text-danger-foreground">Valeur d’origine illisible</span>
              ) : null}
            </dd>
          </div>
          <div className="flex flex-col">
            <dt className="text-xs text-muted-foreground">Formule</dt>
            <dd className="[overflow-wrap:anywhere]">{row.planName ?? "—"}</dd>
            {!row.endDate
              ? <dd>{row.planName ? "Formule ignorée car la date de fin manque. " : ""}Sans abonnement · 0 MAD à encaisser</dd>
              : row.state === "ready"
                ? <dd>Repris de votre ancien fichier · 0 MAD à encaisser</dd>
                : row.errorCodes.some((error) => error.code === "PLAN_REQUIRED")
                  ? <dd>Date sans formule active unique : choisissez une formule ou retirez la date.</dd>
                  : null}
          </div>
          <div className="flex flex-col">
            <dt className="text-xs text-muted-foreground">Date de fin</dt>
            <dd className="font-mono text-xs tabular-nums">
              {row.endDate
                ? formatSiteDate(row.endDate)
                : row.unreadableEndDate !== null ? (
                  <>
                    {row.unreadableEndDate}
                    <span className="ml-2 font-sans text-danger-foreground">Valeur d’origine illisible</span>
                  </>
                ) : "—"}
            </dd>
          </div>
        </dl>
      )}
    </li>
  );
}
