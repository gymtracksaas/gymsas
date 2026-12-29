"use client";

import { useEffect, useId, useRef, useState, type FormEvent } from "react";
import { Alert } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { FieldLabel, operationalFieldClass } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { NativeSelect } from "@/components/ui/select";
import { EmptyState } from "@/components/empty-state";
import { MessageButton } from "../_components/member-message/message-button";
import { recordListClass } from "../_components/record-ui";
import { formatSiteDate } from "@/lib/format";
import {
  createClosureAction,
  extendClosureAction,
  loadClosureDetailAction,
  previewClosureAction,
  undoClosureAction,
} from "./actions";
import {
  closureCountLabel,
  closureDatesLabel,
  closureSummaryFromDetail,
  memberCountLabel,
  type ClosureCandidate,
  type ClosureDetail,
  type ClosureExtendSkip,
  type ClosureExtension,
  type ClosureList,
  type ClosurePreview,
  type ClosureSkipReason,
} from "./contracts";

type Site = { id: string; name: string };

type PreviewState = {
  data: ClosurePreview;
  request: { siteId: string; startsOn: string; endsOn: string; reason: string };
};

function OutcomeMessage({ children }: { children: string }) {
  return <p role="status" className="rounded-xl border border-border bg-muted px-4 py-3 text-sm break-words empty:sr-only">{children}</p>;
}

function skipReasonMessage(reason: ClosureSkipReason): string {
  if (reason === "successor_site") {
    return "Non étendu : un renouvellement ultérieur est sur un site que vous ne gérez pas.";
  }
  if (reason === "successor_changed") {
    return "Non étendu : un renouvellement ultérieur a déjà été modifié ou étendu.";
  }
  if (reason === "already_extended") {
    return "Non étendu : cette fermeture a déjà été appliquée à cet abonnement.";
  }
  return "Non étendu : les nouvelles dates chevaucheraient un autre abonnement.";
}

function canBeExtended(candidate: ClosureCandidate): boolean {
  return !candidate.alreadyExtended && candidate.lostDays > 0 && candidate.skipReason === null;
}

function skipReasonShort(reason: string): string {
  if (reason === "successor_site") return "renouvellement sur un site non accessible";
  if (reason === "successor_changed") return "renouvellement déjà modifié";
  if (reason === "already_extended") return "déjà étendu";
  if (reason === "overlap") return "chevauchement avec un autre abonnement";
  return reason === "changed" ? "modifié depuis l’extension" : "raison inconnue";
}

function ExtensionMessage({ detail, extendedCount, alreadyExtended, extended, skippedCount, skipped }: {
  detail: ClosureDetail;
  extendedCount: number;
  alreadyExtended: number;
  extended: ClosureExtension[];
  skippedCount: number;
  skipped: ClosureExtendSkip[];
}) {
  const parts: string[] = [];
  if (extendedCount > 0 && alreadyExtended > 0) {
    parts.push(`${memberCountLabel(extendedCount)} étendu${extendedCount > 1 ? "s" : ""}. ${memberCountLabel(alreadyExtended)} déjà étendu${alreadyExtended > 1 ? "s" : ""}.`);
  } else if (extendedCount > 0) {
    parts.push(`${memberCountLabel(extendedCount)} étendu${extendedCount > 1 ? "s" : ""}. Les dates de fin ont été mises à jour.`);
  } else if (alreadyExtended > 0 || detail.activeExtensionCount > 0) {
    parts.push("Cette fermeture a déjà été appliquée : aucun nouvel abonnement à étendre.");
  } else {
    parts.push("Aucun abonnement concerné à étendre.");
  }
  const movedCount = extended.filter((item) => item.beforeStartDate !== item.afterStartDate).length;
  if (movedCount > 0) {
    parts.push(movedCount === 1
      ? "1 renouvellement a été décalé pour éviter un chevauchement."
      : `${movedCount} renouvellements ont été décalés pour éviter un chevauchement.`);
  }
  if (skippedCount > 0) {
    const names = skipped.map((entry) => {
      const found = detail.candidates.find((candidate) => candidate.membershipId === entry.membershipId);
      const name = entry.name ?? found?.name ?? "un abonnement";
      return `${name} (${skipReasonShort(entry.reason)})`;
    });
    parts.push(`${memberCountLabel(skippedCount)} non étendu${skippedCount > 1 ? "s" : ""} : ${names.join(", ")}.`);
  }
  return parts.join(" ");
}

function UndoMessage({ detail, restoredCount, skippedCount, skipped }: {
  detail: ClosureDetail;
  restoredCount: number;
  skippedCount: number;
  skipped: Array<{ membershipId: string; name?: string; reason: string }>;
}) {
  const parts: string[] = [];
  if (restoredCount > 0) {
    parts.push(`${memberCountLabel(restoredCount)} restauré${restoredCount > 1 ? "s" : ""}.`);
  }
  if (skippedCount > 0) {
    const names = skipped.map((entry) => {
      const found = detail.candidates.find((candidate) => candidate.membershipId === entry.membershipId);
      const name = entry.name ?? found?.name ?? "un abonnement";
      return `${name} (${skipReasonShort(entry.reason)})`;
    });
    parts.push(`${memberCountLabel(skippedCount)} ignoré${skippedCount > 1 ? "s" : ""} : ${names.join(", ")}.`);
  }
  if (parts.length === 0) {
    return detail.activeExtensionCount === 0
      ? "Aucune extension active à annuler."
      : "Aucun abonnement restauré.";
  }
  return parts.join(" ");
}

function StatusBadge({ candidate }: { candidate: ClosureCandidate }) {
  if (candidate.extensionStatus === "active") {
    return <Badge className="border-success-border bg-success/20 px-2.5 py-0.5 text-success-foreground">Étendu</Badge>;
  }
  if (candidate.extensionStatus === "undone") {
    return <Badge className="border-border bg-muted px-2.5 py-0.5 text-muted-foreground">Extension annulée</Badge>;
  }
  return <Badge className="border-border bg-background px-2.5 py-0.5 text-foreground">À étendre</Badge>;
}

function CandidateFacts({
  lostDays,
  endLabel,
  newEndLabel,
  movedCount,
  movedStartDate,
  movedEndDate,
  skipReason,
}: {
  lostDays: number;
  endLabel: string;
  newEndLabel: string | null;
  movedCount: number;
  movedStartDate: string | null;
  movedEndDate: string | null;
  skipReason: ClosureSkipReason | null;
}) {
  return (
    <>
      <dl className="mt-2 flex flex-wrap gap-x-4 gap-y-1 text-xs text-muted-foreground tabular-nums">
        <div className="flex gap-1"><dt>Jours perdus :</dt><dd className="font-medium text-foreground">{lostDays}</dd></div>
        <div className="flex gap-1"><dt>{newEndLabel ? "Fin actuelle :" : "Fin d’abonnement :"}</dt><dd className="font-medium text-foreground">{endLabel}</dd></div>
        {newEndLabel ? <div className="flex gap-1"><dt>Nouvelle fin :</dt><dd className="font-medium text-foreground">{newEndLabel}</dd></div> : null}
        {movedCount > 0 && movedStartDate && movedEndDate ? (
          <div className="flex gap-1">
            <dt>{movedCount === 1 ? "Renouvellement décalé :" : "Renouvellements décalés :"}</dt>
            <dd className="font-medium text-foreground">
              {movedCount} · {closureDatesLabel(movedStartDate, movedEndDate)}
            </dd>
          </div>
        ) : null}
      </dl>
      {skipReason ? (
        <p className="mt-1 text-xs text-warning-foreground">{skipReasonMessage(skipReason)}</p>
      ) : null}
    </>
  );
}

function PreviewCandidates({ preview, busy, onPage }: {
  preview: ClosurePreview;
  busy: boolean;
  onPage: (offset: number) => void;
}) {
  if (preview.concernedCount === 0) {
    return <p className="text-sm text-muted-foreground">Aucun abonnement actif n’est concerné par ces dates.</p>;
  }
  const firstShown = preview.offset + 1;
  const lastShown = preview.offset + preview.candidates.length;
  return (
    <div className="space-y-2">
      <p className="text-sm font-medium">{memberCountLabel(preview.concernedCount)} concerné{preview.concernedCount > 1 ? "s" : ""}</p>
      <ul className={recordListClass}>
        {preview.candidates.map((candidate) => (
          <li className="px-4 py-3 sm:px-5" key={candidate.membershipId}>
            <div className="flex flex-wrap items-center justify-between gap-2">
              <p className="min-w-0 font-medium break-words">{candidate.name}</p>
              <span className="text-xs text-muted-foreground tabular-nums">Code {candidate.memberCode}</span>
            </div>
            <CandidateFacts
              lostDays={candidate.lostDays}
              endLabel={formatSiteDate(candidate.currentEndDate)}
              newEndLabel={formatSiteDate(candidate.newEndDate)}
              movedCount={candidate.movedCount}
              movedStartDate={candidate.movedStartDate}
              movedEndDate={candidate.movedEndDate}
              skipReason={candidate.skipReason}
            />
          </li>
        ))}
      </ul>
      {preview.offset > 0 || preview.hasMore ? (
        <div className="flex flex-wrap items-center gap-2">
          <Button
            disabled={busy || preview.offset === 0}
            onClick={() => onPage(Math.max(0, preview.offset - preview.limit))}
            size="operational"
            type="button"
            variant="outline"
          >
            Précédents
          </Button>
          <span className="text-xs text-muted-foreground tabular-nums">
            Abonnements {firstShown} à {lastShown} sur {preview.concernedCount}
          </span>
          <Button
            disabled={busy || !preview.hasMore}
            onClick={() => onPage(preview.offset + preview.limit)}
            size="operational"
            type="button"
            variant="outline"
          >
            Suivants
          </Button>
        </div>
      ) : null}
    </div>
  );
}

export function ClosuresWorkspace({
  organizationId,
  sites,
  initialPage,
  readOnly,
}: {
  organizationId: string;
  sites: Site[];
  initialPage: ClosureList;
  readOnly: boolean;
}) {
  const ids = useId();
  const [page, setPage] = useState(initialPage);
  const [siteId, setSiteId] = useState(sites[0]?.id ?? "");
  const [startsOn, setStartsOn] = useState("");
  const [endsOn, setEndsOn] = useState("");
  const [reason, setReason] = useState("");
  const [preview, setPreview] = useState<PreviewState | null>(null);
  const [previewing, setPreviewing] = useState(false);
  const [creating, setCreating] = useState(false);
  const [formError, setFormError] = useState("");
  const [notice, setNotice] = useState("");
  const createKey = useRef<string | null>(null);
  const [detail, setDetail] = useState<ClosureDetail | null>(null);
  const [detailId, setDetailId] = useState<string | null>(null);
  const [detailLoading, setDetailLoading] = useState(false);
  const [detailError, setDetailError] = useState("");
  const [extending, setExtending] = useState(false);
  const [undoing, setUndoing] = useState(false);
  const [confirmingUndo, setConfirmingUndo] = useState(false);
  const extendKeys = useRef(new Map<string, string>());
  const undoKeys = useRef(new Map<string, string>());
  const detailHeading = useRef<HTMLHeadingElement>(null);
  const focusDetail = useRef(false);

  useEffect(() => {
    if (focusDetail.current && detail && !detailLoading) {
      focusDetail.current = false;
      requestAnimationFrame(() => detailHeading.current?.focus());
    }
  }, [detail, detailLoading]);

  function resetPreview() {
    setPreview(null);
    createKey.current = null;
    setFormError("");
    setNotice("");
  }

  function updateListFromDetail(next: ClosureDetail) {
    const item = closureSummaryFromDetail(next);
    setPage((current) => ({
      ...current,
      items: current.items.map((entry) => entry.id === item.id ? item : entry),
    }));
  }

  async function showPreview(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setFormError("");
    setNotice("");
    if (!siteId || !startsOn || !endsOn) {
      setFormError("Choisissez un site et les deux dates de fermeture.");
      return;
    }
    if (endsOn < startsOn) {
      setFormError("La date de fin doit être identique ou postérieure à la date de début.");
      return;
    }
    if (!reason.trim()) {
      setFormError("Indiquez le motif de la fermeture.");
      return;
    }
    setPreviewing(true);
    const outcome = await previewClosureAction({ organizationId, siteId, startsOn, endsOn });
    setPreviewing(false);
    if (!outcome.ok) {
      setPreview(null);
      setFormError(outcome.message);
      return;
    }
    createKey.current = null;
    setPreview({
      data: outcome.preview,
      request: { siteId, startsOn, endsOn, reason: reason.trim() },
    });
  }

  async function loadPreviewPage(offset: number) {
    if (!preview || previewing || creating) return;
    setFormError("");
    setPreviewing(true);
    const request = preview.request;
    const outcome = await previewClosureAction({
      organizationId,
      siteId: request.siteId,
      startsOn: request.startsOn,
      endsOn: request.endsOn,
      limit: preview.data.limit,
      offset,
    });
    setPreviewing(false);
    if (!outcome.ok) {
      setFormError(outcome.message);
      return;
    }
    setPreview({ data: outcome.preview, request });
  }

  async function createClosure() {
    if (!preview || creating) return;
    const key = createKey.current ?? crypto.randomUUID();
    createKey.current = key;
    setCreating(true);
    setFormError("");
    setNotice("");
    const outcome = await createClosureAction({
      organizationId,
      ...preview.request,
      key,
    });
    setCreating(false);
    if (!outcome.ok) {
      setFormError(outcome.message);
      return;
    }
    createKey.current = null;
    const item = closureSummaryFromDetail(outcome.detail);
    setPage((current) => ({
      ...current,
      items: [item, ...current.items.filter((entry) => entry.id !== item.id)],
    }));
    setPreview(null);
    setStartsOn("");
    setEndsOn("");
    setReason("");
    setDetail(outcome.detail);
    setDetailId(outcome.detail.closure.id);
    setDetailError("");
    setConfirmingUndo(false);
    setNotice("Fermeture enregistrée. Vous pouvez maintenant étendre les abonnements concernés.");
  }

  async function loadDetail(id: string, offset = 0) {
    if (detailLoading) return;
    if (detail?.closure.id === id && detail.offset === offset) {
      detailHeading.current?.focus();
      return;
    }
    setDetailId(id);
    setDetailError("");
    setConfirmingUndo(false);
    setDetailLoading(true);
    focusDetail.current = true;
    const outcome = await loadClosureDetailAction({ organizationId, id, offset });
    setDetailLoading(false);
    if (!outcome.ok) {
      setDetail(null);
      setDetailError(outcome.message);
      focusDetail.current = false;
      return;
    }
    setDetail(outcome.detail);
  }

  async function extendClosure() {
    if (!detail || extending) return;
    const membershipIds = detail.candidates
      .filter((candidate) => canBeExtended(candidate))
      .map((candidate) => candidate.membershipId);
    if (membershipIds.length === 0) return;
    const id = detail.closure.id;
    const attempt = `${id}:${membershipIds.join()}`;
    const key = extendKeys.current.get(attempt) ?? crypto.randomUUID();
    extendKeys.current.set(attempt, key);
    setExtending(true);
    setDetailError("");
    setNotice("");
    const outcome = await extendClosureAction({ organizationId, id, key, membershipIds });
    setExtending(false);
    if (!outcome.ok) {
      setDetailError(outcome.message);
      return;
    }
    extendKeys.current.delete(attempt);
    setDetail(outcome.result.detail);
    updateListFromDetail(outcome.result.detail);
    setNotice(ExtensionMessage({
      detail: outcome.result.detail,
      extendedCount: outcome.result.extendedCount,
      alreadyExtended: outcome.result.alreadyExtended,
      extended: outcome.result.extended,
      skippedCount: outcome.result.skippedCount,
      skipped: outcome.result.skipped,
    }));
  }

  async function undoClosure() {
    if (!detail || undoing) return;
    const id = detail.closure.id;
    const key = undoKeys.current.get(id) ?? crypto.randomUUID();
    undoKeys.current.set(id, key);
    setUndoing(true);
    setDetailError("");
    setNotice("");
    const outcome = await undoClosureAction({ organizationId, id, key });
    setUndoing(false);
    if (!outcome.ok) {
      setDetailError(outcome.message);
      return;
    }
    undoKeys.current.delete(id);
    setConfirmingUndo(false);
    setDetail(outcome.result.detail);
    updateListFromDetail(outcome.result.detail);
    setNotice(UndoMessage({
      detail: outcome.result.detail,
      restoredCount: outcome.result.restoredCount,
      skippedCount: outcome.result.skippedCount,
      skipped: outcome.result.skipped,
    }));
  }

  const pending = detail?.candidates.filter((candidate) => canBeExtended(candidate)) ?? [];
  const canExtend = !readOnly && detail !== null && pending.length > 0;
  const canUndo = !readOnly && detail !== null && detail.activeExtensionCount > 0;
  const busy = previewing || creating || extending || undoing || detailLoading;

  return (
    <div className="flex flex-col gap-6">
      {readOnly ? null : (
        <section aria-labelledby={`${ids}-new`} className="flex flex-col gap-4 rounded-3xl border border-border bg-card p-4 sm:p-6">
          <h2 className="text-lg font-semibold" id={`${ids}-new`}>Nouvelle fermeture</h2>
          {sites.length === 0 ? (
            <Alert className="border-warning-border bg-warning/40 text-warning-foreground">
              Aucun site ne vous est attribué pour annoncer une fermeture.
            </Alert>
          ) : (
            <form className="flex flex-col gap-4" noValidate onSubmit={showPreview}>
              <div className="grid gap-4 sm:grid-cols-2">
                <div className="space-y-1.5">
                  <FieldLabel htmlFor={`${ids}-site`}>Site</FieldLabel>
                  <NativeSelect
                    disabled={previewing || creating}
                    id={`${ids}-site`}
                    name="siteId"
                    onChange={(event) => { setSiteId(event.target.value); resetPreview(); }}
                    value={siteId}
                  >
                    {sites.map((site) => <option key={site.id} value={site.id}>{site.name}</option>)}
                  </NativeSelect>
                </div>
                <div className="space-y-1.5">
                  <FieldLabel htmlFor={`${ids}-reason`}>Motif</FieldLabel>
                  <Input
                    className={operationalFieldClass}
                    disabled={previewing || creating}
                    id={`${ids}-reason`}
                    maxLength={500}
                    name="reason"
                    onChange={(event) => { setReason(event.target.value); resetPreview(); }}
                    placeholder="Travaux, congé…"
                    required
                    value={reason}
                  />
                </div>
                <div className="space-y-1.5">
                  <FieldLabel htmlFor={`${ids}-start`}>Du</FieldLabel>
                  <Input
                    className={operationalFieldClass}
                    disabled={previewing || creating}
                    id={`${ids}-start`}
                    name="startsOn"
                    onChange={(event) => { setStartsOn(event.target.value); resetPreview(); }}
                    required
                    type="date"
                    value={startsOn}
                  />
                </div>
                <div className="space-y-1.5">
                  <FieldLabel htmlFor={`${ids}-end`}>Au</FieldLabel>
                  <Input
                    className={operationalFieldClass}
                    disabled={previewing || creating}
                    id={`${ids}-end`}
                    min={startsOn || undefined}
                    name="endsOn"
                    onChange={(event) => { setEndsOn(event.target.value); resetPreview(); }}
                    required
                    type="date"
                    value={endsOn}
                  />
                </div>
              </div>
              <div className="flex flex-wrap items-center gap-3">
                <Button disabled={previewing || creating} size="operational" type="submit">
                  {previewing ? "Calcul de l’aperçu…" : "Afficher l’aperçu"}
                </Button>
                {previewing ? <p role="status" className="text-sm text-muted-foreground">Chargement de l’aperçu…</p> : null}
              </div>
              {formError ? <Alert className="border-danger-border bg-danger/10 text-danger-foreground">{formError}</Alert> : null}
            </form>
          )}

          {preview ? (
            <div className="flex flex-col gap-4 rounded-2xl border border-border bg-background p-4" aria-live="polite">
              <div>
                <h3 className="font-semibold">
                  Aperçu — {preview.data.siteName}, {closureDatesLabel(preview.data.startsOn, preview.data.endsOn)}
                </h3>
                <p className="mt-1 text-sm text-muted-foreground">
                  {closureCountLabel(preview.data.closureDays)} de fermeture. {memberCountLabel(preview.data.concernedCount)} concerné{preview.data.concernedCount > 1 ? "s" : ""}.
                </p>
              </div>
              <PreviewCandidates
                busy={busy}
                onPage={(offset) => { void loadPreviewPage(offset); }}
                preview={preview.data}
              />
              <div className="flex flex-wrap items-center gap-3">
                <Button disabled={creating} onClick={createClosure} size="operational" type="button">
                  {creating ? "Enregistrement…" : "Créer la fermeture"}
                </Button>
                {creating ? <p role="status" className="text-sm text-muted-foreground">Enregistrement de la fermeture…</p> : null}
              </div>
            </div>
          ) : null}
        </section>
      )}

      <OutcomeMessage>{notice}</OutcomeMessage>

      <section aria-labelledby={`${ids}-list`} className="flex flex-col gap-4">
        <h2 className="text-lg font-semibold" id={`${ids}-list`}>Fermetures enregistrées</h2>
        {page.items.length === 0 ? (
          <EmptyState
            title="Aucune fermeture pour le moment"
            description="Créez une fermeture pour voir les abonnements concernés et leur rendre les jours perdus."
          />
        ) : (
          <ul className={recordListClass}>
            {page.items.map((entry) => (
              <li className="flex flex-col gap-3 px-4 py-3.5 sm:flex-row sm:items-center sm:justify-between sm:px-5" key={entry.id}>
                <div className="min-w-0">
                  <p className="font-medium break-words">{entry.siteName}</p>
                  <p className="mt-0.5 text-sm break-words text-muted-foreground">
                    {closureDatesLabel(entry.startsOn, entry.endsOn)} · {closureCountLabel(entry.closureDays)}
                  </p>
                  <p className="mt-0.5 text-sm break-words text-muted-foreground">{entry.reason}</p>
                  <p className="mt-1 text-xs text-muted-foreground">
                    {entry.activeExtensionCount} étendu{entry.activeExtensionCount > 1 ? "s" : ""}
                    {entry.undoneExtensionCount > 0 ? ` · ${entry.undoneExtensionCount} annulé${entry.undoneExtensionCount > 1 ? "s" : ""}` : ""}
                  </p>
                </div>
                <Button
                  aria-expanded={detailId === entry.id}
                  className="w-full sm:w-auto"
                  disabled={detailLoading}
                  onClick={() => loadDetail(entry.id)}
                  size="operational"
                  type="button"
                  variant="outline"
                >
                  {detailId === entry.id && detail ? "Détail affiché" : "Voir le détail"}
                </Button>
              </li>
            ))}
          </ul>
        )}
      </section>

      <section aria-labelledby={`${ids}-detail`} className="flex flex-col gap-4 rounded-3xl border border-border bg-card p-4 sm:p-6">
        <h2 className="text-lg font-semibold outline-none" id={`${ids}-detail`} ref={detailHeading} tabIndex={-1}>Détail de la fermeture</h2>
        {detailLoading ? (
          <p role="status" className="text-sm text-muted-foreground">Chargement du détail…</p>
        ) : null}
        {detailError ? (
          <div className="flex flex-col gap-3">
            <Alert className="border-danger-border bg-danger/10 text-danger-foreground">{detailError}</Alert>
            {detailId ? (
              <div>
                <Button
                  disabled={busy}
                  onClick={() => { setDetail(null); void loadDetail(detailId); }}
                  size="operational"
                  type="button"
                  variant="outline"
                >
                  Réessayer
                </Button>
              </div>
            ) : null}
          </div>
        ) : null}
        {!detail && !detailLoading && !detailError ? (
          <p className="text-sm text-muted-foreground">Sélectionnez une fermeture pour voir les abonnements concernés, étendre leurs dates ou annuler l’extension.</p>
        ) : null}
        {detail ? (
          <div className="flex flex-col gap-5">
            <div className="flex flex-col gap-1">
              <h3 className="text-base font-semibold break-words">{detail.closure.siteName}</h3>
              <p className="text-sm text-muted-foreground">
                {closureDatesLabel(detail.closure.startsOn, detail.closure.endsOn)} · {closureCountLabel(detail.closureDays)}
              </p>
              <p className="text-sm break-words text-muted-foreground">Motif : {detail.closure.reason}</p>
              <p className="text-xs text-muted-foreground">
                {detail.activeExtensionCount} étendu{detail.activeExtensionCount > 1 ? "s" : ""}
                {detail.undoneExtensionCount > 0 ? ` · ${detail.undoneExtensionCount} annulé${detail.undoneExtensionCount > 1 ? "s" : ""}` : ""}
                {" · "}{memberCountLabel(detail.concernedCount)} concerné{detail.concernedCount > 1 ? "s" : ""}
              </p>
            </div>

            {canExtend || canUndo ? (
              <div className="flex flex-col gap-3 sm:flex-row sm:flex-wrap sm:items-center">
                {canExtend ? (
                  <Button disabled={busy} onClick={extendClosure} size="operational" type="button">
                    {extending ? "Extension en cours…" : `Étendre ${memberCountLabel(pending.length)}`}
                  </Button>
                ) : null}
                {canUndo && !confirmingUndo ? (
                  <Button disabled={busy} onClick={() => { setConfirmingUndo(true); setDetailError(""); }} size="operational" type="button" variant="outline">
                    Annuler l’extension
                  </Button>
                ) : null}
                {extending ? <p role="status" className="text-sm text-muted-foreground">Extension des abonnements…</p> : null}
                {undoing ? <p role="status" className="text-sm text-muted-foreground">Annulation de l’extension…</p> : null}
              </div>
            ) : null}
            {canExtend && detail.hasMore ? (
              <p className="text-sm text-muted-foreground">
                L’extension porte sur les {memberCountLabel(pending.length)} affichés sur cette page.
              </p>
            ) : null}

            {confirmingUndo && canUndo ? (
              <div className="flex flex-col gap-3 rounded-2xl border border-warning-border bg-warning/30 p-4" role="group" aria-label="Confirmer l’annulation de l’extension">
                <p className="text-sm text-warning-foreground">
                  Annuler l’extension rend les dates d’avant la fermeture. Les abonnements modifiés depuis seront ignorés.
                </p>
                <div className="flex flex-col gap-2 sm:flex-row">
                  <Button disabled={busy} onClick={undoClosure} size="operational" type="button" variant="destructive">
                    {undoing ? "Annulation…" : "Confirmer l’annulation"}
                  </Button>
                  <Button disabled={busy} onClick={() => setConfirmingUndo(false)} size="operational" type="button" variant="outline">
                    Retour
                  </Button>
                </div>
              </div>
            ) : null}

            {detail.candidates.length === 0 ? (
              <p className="text-sm text-muted-foreground">Aucun abonnement concerné par cette fermeture.</p>
            ) : (
              <ul className={recordListClass}>
                {detail.candidates.map((candidate) => (
                  <li className="flex flex-col gap-3 px-4 py-3.5 sm:flex-row sm:items-start sm:justify-between sm:px-5" key={candidate.membershipId}>
                    <div className="min-w-0">
                      <div className="flex flex-wrap items-center gap-2">
                        <p className="font-medium break-words">{candidate.name}</p>
                        <StatusBadge candidate={candidate} />
                      </div>
                      <p className="mt-0.5 text-xs text-muted-foreground tabular-nums">Code {candidate.memberCode}</p>
                      <CandidateFacts
                        lostDays={candidate.lostDays}
                        endLabel={formatSiteDate(candidate.currentEndDate)}
                        newEndLabel={candidate.extensionStatus === null ? formatSiteDate(candidate.newEndDate) : null}
                        movedCount={candidate.movedCount}
                        movedStartDate={candidate.movedStartDate}
                        movedEndDate={candidate.movedEndDate}
                        skipReason={candidate.skipReason}
                      />
                    </div>
                    {candidate.extensionStatus === "active" ? (
                      <MessageButton
                        aria-label={`Envoyer un message WhatsApp à ${candidate.name}`}
                        className="w-full sm:w-auto"
                        size="operational"
                        subject={{
                          membershipId: candidate.membershipId,
                          memberId: candidate.memberId,
                          siteId: detail.closure.siteId,
                          name: candidate.name,
                          firstName: candidate.firstName,
                          memberCode: String(candidate.memberCode),
                          phone: candidate.phone,
                          facts: { purpose: "closure", endDate: candidate.currentEndDate },
                        }}
                        variant="outline"
                      >
                        WhatsApp
                      </MessageButton>
                    ) : null}
                  </li>
                ))}
              </ul>
            )}
            {detail.concernedCount > 0 && detail.candidates.length > 0 ? (
              <div className="flex flex-wrap items-center gap-2">
                {detail.offset > 0 || detail.hasMore ? (
                  <>
                    <Button
                      disabled={busy || detail.offset === 0}
                      onClick={() => { void loadDetail(detail.closure.id, Math.max(0, detail.offset - detail.limit)); }}
                      size="operational"
                      type="button"
                      variant="outline"
                    >
                      Précédents
                    </Button>
                    <Button
                      disabled={busy || !detail.hasMore}
                      onClick={() => { void loadDetail(detail.closure.id, detail.offset + detail.limit); }}
                      size="operational"
                      type="button"
                      variant="outline"
                    >
                      Suivants
                    </Button>
                  </>
                ) : null}
                <p className="text-xs text-muted-foreground tabular-nums">
                  Abonnements {detail.offset + 1} à {detail.offset + detail.candidates.length} sur {detail.concernedCount}
                </p>
              </div>
            ) : null}
          </div>
        ) : null}
      </section>
    </div>
  );
}
