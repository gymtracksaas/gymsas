"use client";

import { useEffect, useRef, useState, useTransition, type FormEvent } from "react";

import { Button } from "@/components/ui/button";
import { Dialog, DialogActions, DialogContent, DialogHeader } from "@/components/ui/dialog";
import { operationalFieldClass } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { NativeSelect } from "@/components/ui/select";
import { currentSessionRevision } from "@/lib/auth/session-revision";
import { formatPrice, MOROCCO_TIME_ZONE } from "@/lib/format";
import { markDashboardDataChanged } from "@/lib/view-data/route-freshness";
import { validCalendarDate } from "@/lib/api/timestamp";
import { siteToday } from "../../deadlines/receipt";
import { assignCoverageBatchAction, previewCoverageBatchAction } from "../actions";
import {
  COVERAGE_CHANGED_MESSAGE,
  COVERAGE_DISCLAIMER,
  COVERAGE_UNCERTAIN_MESSAGE,
  coverageAssignedSummary,
  coverageConfirmLabel,
  coveragePreviewSummary,
  coverageProtectedReason,
  type CoverageAssignResult,
  type CoveragePreview,
  type CoverageSelectionRequest,
} from "../coverage-batch";
import { loadRegistrationPlans } from "../register-plans";
import type { RegistrationPlanOption } from "../register-options";

type PlanLoad =
  | { status: "loading" }
  | { status: "ready"; plans: RegistrationPlanOption[] }
  | { status: "denied" }
  | { status: "unavailable" };

interface SaveAttempt {
  key: string;
  planId: string;
  planName: string;
  endDate: string;
  memberIds: string[];
}

export default function CoverageBatchDialog({
  organizationId,
  selection,
  onClose,
  onCloseAutoFocus,
}: {
  organizationId: string;
  selection: CoverageSelectionRequest;
  onClose: (summary: string | null, refresh: boolean) => void;
  onCloseAutoFocus: (event: Event) => void;
}) {
  const [planLoad, setPlanLoad] = useState<PlanLoad>({ status: "loading" });
  const [loadVersion, setLoadVersion] = useState(0);
  const [planId, setPlanId] = useState("");
  const [endDate, setEndDate] = useState("");
  const [today] = useState(() => siteToday(MOROCCO_TIME_ZONE));
  const [preview, setPreview] = useState<CoveragePreview | null>(null);
  const [changedNotice, setChangedNotice] = useState(false);
  const [saveKey, setSaveKey] = useState(() => crypto.randomUUID());
  const [attempt, setAttempt] = useState<SaveAttempt | null>(null);
  const [done, setDone] = useState<{ message: string } | null>(null);
  const [notice, setNotice] = useState("");
  const [busy, setBusy] = useState<"preview" | "save" | null>(null);
  const [, startTransition] = useTransition();
  const inFlight = useRef(false);
  const stale = useRef(false);

  useEffect(() => {
    let cancelled = false;
    void loadRegistrationPlans(organizationId, currentSessionRevision()).then((result) => {
      if (cancelled) return;
      if (result.kind === "ready") setPlanLoad({ status: "ready", plans: result.plans });
      else setPlanLoad({ status: result.kind });
    }, () => {
      if (!cancelled) setPlanLoad({ status: "unavailable" });
    });
    return () => { cancelled = true; };
  }, [organizationId, loadVersion]);

  const plans = planLoad.status === "ready" ? planLoad.plans : [];
  const selectedPlan = plans.find((item) => item.id === planId);
  const attemptPlan = attempt ? plans.find((item) => item.id === attempt.planId) : undefined;
  const selectPlanId = attempt ? (attemptPlan?.id ?? "") : (selectedPlan?.id ?? "");
  const locked = busy !== null || attempt !== null || done !== null;

  function runAction(kind: "preview" | "save", action: () => Promise<void>) {
    if (inFlight.current) return;
    inFlight.current = true;
    setBusy(kind);
    startTransition(async () => {
      try {
        await action();
      } finally {
        inFlight.current = false;
        setBusy(null);
      }
    });
  }

  function close() {
    if (busy !== null) return;
    const refresh = stale.current;
    stale.current = false;
    onClose(done?.message ?? null, refresh);
  }

  function resetPreview() {
    setPreview(null);
    setChangedNotice(false);
    setNotice("");
  }

  function choosePlan(event: { target: { value: string } }) {
    if (locked) return;
    const next = plans.find((item) => item.id === event.target.value);
    setPlanId(next?.id ?? "");
    resetPreview();
  }

  function chooseEndDate(event: { target: { value: string } }) {
    if (locked) return;
    setEndDate(event.target.value);
    resetPreview();
  }

  function verify() {
    const plan = plans.find((item) => item.id === planId);
    if (!plan) { setNotice("Choisissez une formule active."); return; }
    if (!validCalendarDate(endDate)) { setNotice("Choisissez une date de fin valide."); return; }
    if (today && endDate < today) { setNotice("Choisissez une date de fin aujourd’hui ou plus tard."); return; }
    runAction("preview", async () => {
      let result;
      try {
        result = await previewCoverageBatchAction(organizationId, plan.id, endDate, selection);
      } catch {
        setNotice("Nous n’avons pas pu vérifier les membres. Réessayez.");
        return;
      }
      if (!result.ok) { setNotice(result.message); return; }
      setPreview(result.preview);
      setSaveKey(crypto.randomUUID());
      setChangedNotice(false);
      setNotice("");
    });
  }

  function saveAttempt(body: SaveAttempt, currentPreview: CoveragePreview | null) {
    runAction("save", async () => {
      let result;
      try {
        result = await assignCoverageBatchAction(organizationId, body.key, body.planId, body.endDate, body.memberIds);
        stale.current = true;
      } catch {
        stale.current = true;
        setAttempt(body);
        setNotice(COVERAGE_UNCERTAIN_MESSAGE);
        return;
      }
      if (!result.ok) {
        if (result.outcomeUnknown) {
          setAttempt(body);
          setNotice(COVERAGE_UNCERTAIN_MESSAGE);
          return;
        }
        setAttempt(null);
        setNotice(result.message);
        return;
      }
      if (result.result.state === "changed") {
        const changed: Extract<CoverageAssignResult, { state: "changed" }> = result.result;
        setAttempt(null);
        setChangedNotice(true);
        setPreview((previous) => {
          const base = currentPreview ?? previous;
          return {
            selected: changed.change.length + changed.protected.length + changed.missing,
            change: changed.change,
            protected: changed.protected,
            missing: changed.missing,
            plan: base?.plan ?? { id: body.planId, name: body.planName },
            endDate: base?.endDate ?? body.endDate,
          };
        });
        setSaveKey(crypto.randomUUID());
        setNotice("");
        return;
      }
      const assigned: Extract<CoverageAssignResult, { state: "assigned" }> = result.result;
      setAttempt(null);
      setDone({ message: coverageAssignedSummary(assigned.count, body.planName, body.endDate) });
      setSaveKey(crypto.randomUUID());
      setNotice("");
      markDashboardDataChanged({ sessionRevision: currentSessionRevision(), organizationId });
    });
  }

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy !== null || done !== null) return;
    if (attempt) {
      const body = attempt;
      saveAttempt(body, preview);
      return;
    }
    if (preview) {
      if (preview.change.length === 0) return;
      const body: SaveAttempt = {
        key: saveKey,
        planId: preview.plan.id,
        planName: preview.plan.name,
        endDate: preview.endDate,
        memberIds: preview.change,
      };
      saveAttempt(body, preview);
      return;
    }
    verify();
  }

  function retryPlans() {
    setPlanLoad({ status: "loading" });
    setLoadVersion((version) => version + 1);
  }

  const busyText = busy === "preview" ? "Vérification…" : busy === "save" ? "Enregistrement…" : "";

  return (
    <Dialog open onOpenChange={(open) => { if (!open && busy === null && attempt === null) close(); }}>
      <DialogContent
        className="sm:max-w-lg"
        lang="fr-MA"
        onCloseAutoFocus={onCloseAutoFocus}
        onOpenAutoFocus={(event) => {
          event.preventDefault();
          if (event.target instanceof HTMLElement) event.target.querySelector("h2")?.focus();
        }}
        onPointerDownOutside={(event) => event.preventDefault()}
      >
        <DialogHeader
          closeDisabled={busy !== null || attempt !== null}
          closeLabel="Fermer la fenêtre"
          description="Choisissez une formule et une date de fin pour les membres sélectionnés."
          title="Donner une formule"
        />
        {done ? (
          <div className="mt-2 space-y-4">
            <p className="rounded-xl border border-emerald-500/35 bg-emerald-500/10 px-4 py-3 text-sm font-medium text-foreground" role="status" aria-live="polite">
              {done.message}
            </p>
            <DialogActions>
              <Button onClick={close} size="operational" type="button" variant="outline">Fermer</Button>
            </DialogActions>
          </div>
        ) : (
          <form aria-busy={busy !== null} className="mt-2 space-y-4" onSubmit={submit}>
            <p className="text-sm text-muted-foreground">{COVERAGE_DISCLAIMER}</p>
            {planLoad.status === "loading" ? (
              <p className="rounded-xl border border-border bg-muted/40 px-4 py-3 text-sm text-muted-foreground" role="status">Chargement des formules…</p>
            ) : planLoad.status === "denied" ? (
              <p className="rounded-xl border border-danger-border bg-danger/40 px-4 py-3 text-sm text-danger-foreground" role="alert">Votre rôle ne permet pas de choisir une formule.</p>
            ) : planLoad.status === "unavailable" ? (
              <div className="space-y-2 rounded-xl border border-danger-border bg-danger/40 px-4 py-3 text-sm text-danger-foreground" role="alert">
                <p>Les formules n’ont pas pu être chargées.</p>
                <Button onClick={retryPlans} size="operational" type="button" variant="outline">Réessayer</Button>
              </div>
            ) : plans.length === 0 ? (
              <p className="rounded-xl border border-border bg-muted/40 px-4 py-3 text-sm text-muted-foreground" role="status">Aucune formule active n’est disponible. Créez une formule avant de donner un abonnement.</p>
            ) : (
              <>
                <div className="space-y-1.5">
                  <label className="block text-sm font-medium text-foreground" htmlFor="coverage-plan">Formule</label>
                  <NativeSelect
                    className={operationalFieldClass}
                    disabled={locked}
                    id="coverage-plan"
                    onChange={choosePlan}
                    required
                    value={selectPlanId}
                  >
                    <option disabled value="">Choisir une formule</option>
                    {plans.map((item) => <option key={item.id} value={item.id}>{item.name} · {formatPrice(item.price)}</option>)}
                  </NativeSelect>
                </div>
                <div className="space-y-1.5">
                  <label className="block text-sm font-medium text-foreground" htmlFor="coverage-end-date">Date de fin</label>
                  <Input
                    className={operationalFieldClass}
                    disabled={locked}
                    id="coverage-end-date"
                    min={today || undefined}
                    onChange={chooseEndDate}
                    required
                    type="date"
                    value={attempt?.endDate ?? endDate}
                  />
                </div>
              </>
            )}
            {preview ? (
              <div className="space-y-3 rounded-xl border border-border bg-background px-4 py-3 text-sm">
                <p className="font-medium text-foreground" role="status" aria-live="polite">{coveragePreviewSummary(preview)}</p>
                {changedNotice ? <p className="text-warning-foreground" role="alert">{COVERAGE_CHANGED_MESSAGE}</p> : null}
                {preview.protected.length > 0 ? (
                  <div>
                    <p className="font-medium text-foreground">Membres protégés</p>
                    <ul aria-label="Membres protégés" className="mt-1 max-h-48 space-y-1.5 overflow-y-auto pr-0.5">
                      {preview.protected.map((member) => (
                        <li className="flex flex-wrap items-baseline gap-x-2" key={member.id}>
                          <span className="font-medium break-words text-foreground">{member.fullName}</span>
                          <span className="text-muted-foreground tabular-nums">{member.memberCode}</span>
                          <span className="text-muted-foreground">{coverageProtectedReason(member)}</span>
                        </li>
                      ))}
                    </ul>
                  </div>
                ) : null}
                {preview.missing > 0 ? (
                  <p className="text-muted-foreground">
                    {preview.missing === 1 ? "1 membre n’est plus disponible." : `${preview.missing} membres ne sont plus disponibles.`}
                  </p>
                ) : null}
              </div>
            ) : null}
            <p className="text-sm text-danger-foreground empty:sr-only" role="status" aria-live="polite">{busyText || notice}</p>
            <DialogActions>
              <Button disabled={busy !== null || attempt !== null} onClick={close} size="operational" type="button" variant="outline">
                Annuler
              </Button>
              {attempt ? (
                <Button disabled={busy !== null} size="operational" type="submit">
                  {busy === "save" ? "Vérification…" : "Vérifier le résultat"}
                </Button>
              ) : preview ? (
                preview.change.length > 0 ? (
                  <Button disabled={busy !== null} size="operational" type="submit">
                    {busy === "save" ? "Enregistrement…" : coverageConfirmLabel(preview.change.length)}
                  </Button>
                ) : null
              ) : planLoad.status === "ready" && plans.length > 0 ? (
                <Button disabled={busy !== null} size="operational" type="submit">
                  {busy === "preview" ? "Vérification…" : "Vérifier"}
                </Button>
              ) : null}
            </DialogActions>
          </form>
        )}
      </DialogContent>
    </Dialog>
  );
}
