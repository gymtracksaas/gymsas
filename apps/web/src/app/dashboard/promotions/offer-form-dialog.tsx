"use client";

import { useEffect, useId, useState, type FormEvent, type ReactNode } from "react";
import { DiscardChangesDialog, useUnsavedChanges } from "@/components/unsaved-changes";
import { Button } from "@/components/ui/button";
import { Dialog, DialogActions, DialogContent, DialogHeader } from "@/components/ui/dialog";
import { FieldLabel, operationalFieldClass } from "@/components/ui/field";
import { NativeSelect } from "@/components/ui/select";
import { currentSessionRevision } from "@/lib/auth/session-revision";
import { MOROCCO_TIME_ZONE, formatMad } from "@/lib/format";
import { siteToday } from "../deadlines/receipt";
import { loadRegistrationPlans } from "../members/register-plans";
import {
  OFFER_NAME_LIMIT, audienceLabels, checkOffer, isAudience, isReduction, readReduction, reducedPriceMinor, reductionLabels,
  type OfferDraft, type OfferField, type OfferOutcome, type OfferPlan, type OfferTerms,
} from "./contracts";

type PlanLoad = { status: "loading" | "denied" | "unavailable" } | { status: "ready"; plans: OfferPlan[] };
type Save = (terms: OfferTerms) => Promise<OfferOutcome>;

const valueLabels = { percent: "Réduction (%)", amount: "Montant en moins (MAD)", price: "Prix spécial (MAD)" } as const;

function Problem({ id, text }: { id: string; text: string }) {
  return text ? <p className="text-sm text-danger-foreground" id={id} role="alert">{text}</p> : null;
}

function OfferForm({ busy, initial, onBusy, onCancel, onSaved, onStale, plans, save, track }: {
  busy: boolean;
  initial: OfferDraft;
  onBusy: (busy: boolean) => void;
  onCancel: () => void;
  onSaved: () => void;
  onStale: () => void;
  plans: OfferPlan[];
  save: Save;
  track: ReturnType<typeof useUnsavedChanges>["track"];
}) {
  const id = useId();
  const [draft, setDraft] = useState(initial);
  const [today] = useState(() => siteToday(MOROCCO_TIME_ZONE));
  const [problem, setProblem] = useState<{ field: OfferField | null; message: string } | null>(null);
  const reduction = readReduction(draft);
  const problemOf = (field: OfferField) => (problem?.field === field ? problem.message : "");
  const fieldId = (field: OfferField) => `${id}-${field}`;

  function edit(change: Partial<OfferDraft>) {
    setDraft((current) => ({ ...current, ...change }));
    setProblem(null);
  }

  function field(name: OfferField, hint?: string) {
    const refused = problemOf(name);
    return {
      "aria-describedby": [refused && `${fieldId(name)}-problem`, hint].filter(Boolean).join(" ") || undefined,
      "aria-invalid": refused ? true : undefined,
      className: operationalFieldClass,
      disabled: busy,
      id: fieldId(name),
      name,
    };
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy) return;
    const form = event.currentTarget;
    const checked = checkOffer(draft, plans, today);
    if (!checked.ok) {
      setProblem(checked);
      form.querySelector<HTMLElement>(`[name="${checked.field}"]`)?.focus();
      return;
    }
    const revision = currentSessionRevision();
    setProblem(null);
    onBusy(true);
    const result = await save(checked.terms).catch(() => ({
      ok: false as const, refresh: true, message: "Nous n’avons pas pu confirmer l’enregistrement. Vérifiez la liste des offres avant de réessayer.",
    }));
    if (currentSessionRevision() !== revision) return;
    onBusy(false);
    if (result.ok) {
      onSaved();
      return;
    }
    setProblem({ field: null, message: result.message });
    if (result.refresh) onStale();
  }

  function dateField(name: "startsOn" | "endsOn", label: string, hint: string): ReactNode {
    return (
      <div className="space-y-1.5">
        <FieldLabel htmlFor={fieldId(name)}>{label}</FieldLabel>
        <input {...field(name, `${fieldId(name)}-hint`)} onChange={({ target }) => edit(name === "startsOn" ? { startsOn: target.value } : { endsOn: target.value })} type="date" value={draft[name]} />
        <Problem id={`${fieldId(name)}-problem`} text={problemOf(name)} />
        <p className="text-sm text-muted-foreground" id={`${fieldId(name)}-hint`}>{hint}</p>
      </div>
    );
  }

  return (
    <form aria-busy={busy} className="mt-2 space-y-5" noValidate onSubmit={submit} ref={track}>
      <div className="space-y-1.5">
        <FieldLabel htmlFor={fieldId("name")}>Nom de l’offre</FieldLabel>
        <input {...field("name")} autoComplete="off" maxLength={OFFER_NAME_LIMIT} onChange={(event) => edit({ name: event.target.value })} value={draft.name} />
        <Problem id={`${fieldId("name")}-problem`} text={problemOf("name")} />
      </div>
      <div className="space-y-1.5">
        <FieldLabel htmlFor={`${id}-audience`}>Pour qui</FieldLabel>
        <NativeSelect
          disabled={busy}
          id={`${id}-audience`}
          name="audience"
          onChange={({ target }) => { if (isAudience(target.value)) edit({ audience: target.value }); }}
          value={draft.audience}
        >
          {Object.entries(audienceLabels).map(([key, label]) => <option key={key} value={key}>{label}</option>)}
        </NativeSelect>
        <p className="text-sm text-muted-foreground">Un nouveau membre n’a encore eu aucun abonnement dans votre salle. Un premier abonnement annulé ne compte pas.</p>
      </div>
      <div className="grid gap-5 sm:grid-cols-2">
        <div className="space-y-1.5">
          <FieldLabel htmlFor={`${id}-reduction`}>Type de réduction</FieldLabel>
          <NativeSelect
            disabled={busy}
            id={`${id}-reduction`}
            name="reduction"
            onChange={({ target }) => { if (isReduction(target.value)) edit({ reduction: target.value, value: "" }); }}
            value={draft.reduction}
          >
            {Object.entries(reductionLabels).map(([key, label]) => <option key={key} value={key}>{label}</option>)}
          </NativeSelect>
        </div>
        <div className="space-y-1.5">
          <FieldLabel htmlFor={fieldId("value")}>{valueLabels[draft.reduction]}</FieldLabel>
          <input {...field("value")} autoComplete="off" inputMode={draft.reduction === "percent" ? "numeric" : "decimal"} maxLength={16} onChange={(event) => edit({ value: event.target.value })} value={draft.value} />
          <Problem id={`${fieldId("value")}-problem`} text={problemOf("value")} />
        </div>
      </div>
      <fieldset aria-describedby={problemOf("planIds") ? `${fieldId("planIds")}-problem` : undefined} className="space-y-2" disabled={busy}>
        <legend className="text-sm font-medium">Formules et nouveaux prix</legend>
        <ul className="divide-y divide-border rounded-xl border border-border">
          {plans.map((plan) => {
            const chosen = draft.planIds.includes(plan.id);
            const reduced = chosen && reduction.ok ? reducedPriceMinor(plan.priceMinor, reduction.terms) : undefined;
            return (
              <li key={plan.id}>
                <label className="flex min-h-11 items-start gap-3 px-3 py-2.5 text-sm">
                  <input
                    checked={chosen}
                    className="mt-0.5 size-5 shrink-0"
                    name="planIds"
                    onChange={({ target }) => edit({
                      planIds: target.checked ? [...draft.planIds, plan.id] : draft.planIds.filter((planId) => planId !== plan.id),
                    })}
                    type="checkbox"
                    value={plan.id}
                  />
                  <span className="min-w-0 flex-1">
                    <span className="block font-medium wrap-anywhere">{plan.isActive ? plan.name : `${plan.name} (inactive)`}</span>
                    <span className="block tabular-nums text-muted-foreground">
                      {reduced ? <><strong className="font-semibold text-foreground">{formatMad(reduced)}</strong> au lieu de {formatMad(plan.priceMinor)}</> : formatMad(plan.priceMinor)}
                      {reduced === null ? <span className="block text-danger-foreground">Impossible avec cette réduction.</span> : null}
                    </span>
                  </span>
                </label>
              </li>
            );
          })}
        </ul>
        <Problem id={`${fieldId("planIds")}-problem`} text={problemOf("planIds")} />
      </fieldset>
      <div className="grid gap-5 sm:grid-cols-2">
        {dateField("startsOn", "Premier jour (facultatif)", "Sans date, l’offre attend que vous la démarriez.")}
        {dateField("endsOn", "Dernier jour inclus (facultatif)", "Sans date, l’offre continue jusqu’à ce que vous l’arrêtiez.")}
      </div>
      {draft.startsOn && draft.startsOn <= today ? <p className="text-sm" role="status">Cette offre sera en cours dès l’enregistrement.</p> : null}
      {problem && !problem.field ? <p className="text-sm text-danger-foreground" role="alert">{problem.message}</p> : null}
      <DialogActions>
        <Button disabled={busy} onClick={onCancel} size="operational" type="button" variant="outline">Annuler</Button>
        <Button aria-disabled={busy || undefined} className="aria-disabled:opacity-50" size="operational" type="submit">{busy ? "Enregistrement…" : "Enregistrer l’offre"}</Button>
      </DialogActions>
    </form>
  );
}

export function OfferFormDialog({ draft, offerPlans, onClose, onCloseAutoFocus, onSaved, onStale, organizationId, save, title }: {
  draft: OfferDraft;
  offerPlans: readonly OfferPlan[];
  onClose: () => void;
  onCloseAutoFocus: (event: Event) => void;
  onSaved: () => void;
  onStale: () => void;
  organizationId: string;
  save: Save;
  title: string;
}) {
  const guard = useUnsavedChanges();
  const [busy, setBusy] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const [load, setLoad] = useState<PlanLoad>({ status: "loading" });

  useEffect(() => {
    let cancelled = false;
    void loadRegistrationPlans(organizationId, currentSessionRevision()).then((result) => {
      if (cancelled) return;
      if (result.kind !== "ready") {
        setLoad({ status: result.kind });
        return;
      }
      const active = result.plans.map(({ id, name, price }) => ({
        id: id.toLowerCase(), name, isActive: true, priceMinor: BigInt(price.replace(".", "")).toString(),
      }));
      const listed = new Set(active.map(({ id }) => id));
      setLoad({ status: "ready", plans: [...active, ...offerPlans.filter(({ id }) => !listed.has(id))] });
    }, () => {
      if (!cancelled) setLoad({ status: "unavailable" });
    });
    return () => { cancelled = true; };
  }, [attempt, offerPlans, organizationId]);

  const cancel = () => { if (!busy) guard.run(onClose); };

  return (
    <Dialog open onOpenChange={(open) => { if (!open) cancel(); }}>
      <DialogContent
        lang="fr-MA"
        onCloseAutoFocus={onCloseAutoFocus}
        onFocusOutside={(event) => event.preventDefault()}
        onPointerDownOutside={(event) => event.preventDefault()}
      >
        <DialogHeader closeDisabled={busy} description="Le nouveau prix s’affiche pour chaque formule choisie." title={title} />
        {load.status === "loading" ? <p className="mt-2 text-sm text-muted-foreground" role="status">Chargement des formules…</p> : null}
        {load.status === "denied" ? <p className="mt-2 text-sm text-danger-foreground" role="alert">Votre accès a changé. Rechargez la page.</p> : null}
        {load.status === "unavailable" ? (
          <div className="mt-2 space-y-3" role="alert">
            <p className="text-sm text-danger-foreground">Les formules n’ont pas pu être chargées.</p>
            <Button
              onClick={() => {
                setLoad({ status: "loading" });
                setAttempt((current) => current + 1);
              }}
              size="operational"
              type="button"
              variant="outline"
            >
              Réessayer
            </Button>
          </div>
        ) : null}
        {load.status === "ready" && !load.plans.length ? <p className="mt-2 text-sm" role="status">Créez d’abord une formule active dans la page Formules.</p> : null}
        {load.status === "ready" && load.plans.length ? (
          <OfferForm
            busy={busy}
            initial={draft}
            onBusy={setBusy}
            onCancel={cancel}
            onSaved={onSaved}
            onStale={onStale}
            plans={load.plans}
            save={save}
            track={guard.track}
          />
        ) : null}
        <DiscardChangesDialog guard={guard} />
      </DialogContent>
    </Dialog>
  );
}
