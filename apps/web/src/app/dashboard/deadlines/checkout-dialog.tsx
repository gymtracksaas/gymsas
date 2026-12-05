"use client";

import { Dialog } from "radix-ui";
import { createContext, useContext, useEffect, useState, useTransition, type FormEvent, type ReactNode } from "react";
import { useRouter } from "next/navigation";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { cashCodeCopy, type CashCodeLocale } from "./cash-code-copy";
import { collectCash, configureCode, renew, reverseCash } from "./checkout-actions";
import { canCollectCash, canReadCashReceipts, canRenewWithCollect, canReverseCash, type Deadline } from "./contracts";
import { parseCheckoutRead, type CheckoutReadResult } from "./checkout-response";
import { checkoutOperation } from "./checkout-flow";
import { captureRenewalAttempt, type RenewalAttempt } from "./renewal-attempt";
import { formatMad, formatSiteDate, formatSiteDateTime, MOROCCO_TIME_ZONE } from "@/lib/format";
import { membershipWindow } from "./receipt";
import { ReceiptSummaryCard } from "./receipt-summary";
import type { MeContextOrganization } from "@/lib/api/me-context";

type Task = { kind: "code" } | { kind: "cash"; row: Deadline } | { kind: "renew"; row: RenewalTarget };
export type RenewalTarget = { membershipId: string; name: string; memberNumber: string | null; site: string };
type Loaded<F extends (...args: never[]) => Promise<unknown>> =
  Extract<Awaited<ReturnType<F>>, { ok: true }> extends { data: infer T } ? T : never;
type CashRead = Extract<CheckoutReadResult, { kind: "cash" }>;
type Receipt = Loaded<typeof collectCash>;
type RenewalReceipt = Loaded<typeof renew>["receipt"];
type WorkspaceValue = {
  open: (task: Task) => void;
  canCollect: boolean;
  canViewReceipts: boolean;
  canRenew: boolean;
  canReverse: boolean;
  cashPinRequired: boolean;
  hasCashPin: boolean;
  cashCodeLocale: CashCodeLocale;
  sites: MeContextOrganization["sites"];
};
const Workspace = createContext<WorkspaceValue | null>(null);
const selectClass = "h-11 w-full rounded-lg border border-border bg-background px-3";
export function CheckoutWorkspace({ organization, children, cashCodeLocale = "fr" }: {
  organization: MeContextOrganization;
  children: ReactNode;
  cashCodeLocale?: CashCodeLocale;
}) {
  const [task, setTask] = useState<Task | null>(null);
  const value: WorkspaceValue = {
    open: setTask,
    canCollect: canCollectCash(organization),
    canViewReceipts: canReadCashReceipts(organization),
    canRenew: canRenewWithCollect(organization),
    canReverse: canReverseCash(organization),
    cashPinRequired: organization.cashPinRequired,
    hasCashPin: organization.hasCashPin,
    cashCodeLocale,
    sites: organization.sites,
  };
  return <Workspace.Provider value={value}>{children}{task &&
    <CheckoutDialog key={task.kind === "code" ? "code" : task.kind + task.row.membershipId + (task.kind === "cash" ? task.row.periodId ?? "" : "")}
      org={organization.id} task={task} dismiss={() => setTask(null)} />}</Workspace.Provider>;
}

export function CodeButton() {
  const workspace = useContext(Workspace);
  if (!workspace?.canCollect) return null;
  return <Button className="h-10 px-4 max-sm:h-11" type="button" variant="outline" onClick={() => workspace.open({ kind: "code" })}>
    {cashCodeCopy[workspace.cashCodeLocale].title}
  </Button>;
}

export function RenewButton({ membership, className }: { membership: RenewalTarget; className?: string }) {
  const workspace = useContext(Workspace);
  if (!workspace?.canRenew) return null;
  return <Button type="button" variant="outline" className={className} onClick={() => workspace.open({ kind: "renew", row: membership })}>Renouveler</Button>;
}

export function RowActions({ row }: { row: Deadline }) {
  const workspace = useContext(Workspace);
  if (!workspace) return null;
  const collectible = workspace.canCollect && !!row.periodId && (row.paymentState === "unpaid" || row.paymentState === "overdue");
  return <div className="flex flex-wrap items-center gap-3">
    {collectible && <label className="flex min-h-10 cursor-pointer items-center gap-2"><input type="checkbox" checked={false}
      onChange={() => workspace.open({ kind: "cash", row })} />Payé</label>}
    {workspace.canViewReceipts && row.paymentState === "paid" && <><input type="checkbox" checked disabled aria-label="Règlement confirmé" />
      <Button type="button" variant="outline" onClick={() => workspace.open({ kind: "cash", row })}>Voir le reçu</Button></>}
    {row.paymentState === "review" && <small>Période de règlement manquante</small>}
    {workspace.canRenew && <RenewButton membership={{ membershipId: row.membershipId, name: row.name, memberNumber: row.memberNumber, site: row.site }} />}
  </div>;
}

function CheckoutDialog({ org, task, dismiss }: { org: string; task: Task; dismiss: () => void }) {
  const workspace = useContext(Workspace);
  const router = useRouter();
  const open = workspace?.open ?? (() => undefined);
  const cashPinRequired = workspace?.cashPinRequired ?? false;
  const hasCashPin = workspace?.hasCashPin ?? false;
  const cashCodeLocale = workspace?.cashCodeLocale ?? "fr";
  const dialogCopy = cashCodeCopy[task.kind === "code" ? cashCodeLocale : "fr"];
  const [period, setPeriod] = useState<CashRead["period"]>();
  const [options, setOptions] = useState<Extract<CheckoutReadResult, { kind: "renew" }>["options"]>();
  const [receipt, setReceipt] = useState<Receipt>();
  const [summary, setSummary] = useState<RenewalReceipt>();
  const [correction, setCorrection] = useState(false);
  const [pinFallback, setPinFallback] = useState(false);
  const [notice, setNotice] = useState("");
  const [done, setDone] = useState(false);
  const [pending, startTransition] = useTransition();
  const [key] = useState(() => crypto.randomUUID());
  const [planId, setPlan] = useState("");
  const [start, setStart] = useState("");
  const [attempt, setAttempt] = useState<RenewalAttempt | undefined>();
  const plan = options?.plans.find(item => item.id === planId);
  const free = plan?.price === "0.00";
  const end = plan && start ? membershipWindow(start, plan.months).endDate : "";
  const pinShown = task.kind === "code" ||
    (task.kind === "cash" && (cashPinRequired || pinFallback)) ||
    (task.kind === "renew" && !!plan && !free && (cashPinRequired || pinFallback));
  const frozen = pending || (attempt !== undefined && !done);

  useEffect(() => {
    if (task.kind === "code") return;
    const id = task.kind === "renew" ? task.row.membershipId : task.row.periodId;
    if (!id) return;

    const controller = new AbortController();
    async function load() {
      const response = await fetch("/dashboard/deadlines/checkout-read", {
        method: "POST",
        cache: "no-store",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ organizationId: org, kind: task.kind, id }),
        signal: controller.signal,
      });
      if (!response.ok) throw Error("Checkout read failed");
      const payload: unknown = await response.json();
      const result = parseCheckoutRead(payload);
      if (controller.signal.aborted) return;
      if (!result.ok) return setNotice(result.message);
      if (result.kind === "renew") {
        setOptions(result.options);
        setStart(result.options.start);
        setPlan(result.options.plans.some(plan => plan.id === result.options.planId) ? result.options.planId : "");
      } else {
        setPeriod(result.period);
        if (result.receipt?.ok) setReceipt(result.receipt.data);
        else if (result.receipt) setNotice(result.receipt.message);
      }
    }
    load().catch(() => {
      if (!controller.signal.aborted) setNotice("Impossible de charger les détails. Rouvrez cette fenêtre.");
    });
    return () => controller.abort();
  }, [org, task]);

  function cashCodeRequired(result: { code?: string }) {
    if (result.code !== "CASH_CODE_REQUIRED" || pinShown) return false;
    setPinFallback(true);
    setDone(false);
    setNotice("Un code de caisse à 4 chiffres est requis. Saisissez votre code ci-dessous, ou configurez-le d’abord.");
    return true;
  }

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (pending || done) return;
    const form = event.currentTarget;
    const data = new FormData(form);
    const pin = pinShown ? String(data.get("pin") ?? "") : null;
    if (task.kind === "code" && pin !== data.get("confirmation")) { setNotice(dialogCopy.mismatch); return; }
    form.querySelectorAll<HTMLInputElement>('input[type="password"]').forEach(input => { input.value = ""; });
    setNotice("");
    startTransition(async () => {
      try {
        const operation = checkoutOperation(task, correction, !!receipt);
        if (operation === "code") {
          const result = await configureCode(org, pin ?? "", String(data.get("password")), cashCodeLocale);
          if (!result.ok) return setNotice(result.message);
          setNotice(dialogCopy.saved);
        } else if (operation === "correction" && receipt) {
          const result = await reverseCash(org, key, receipt.id, String(data.get("reason")), pin);
          if (!result.ok) {
            if (!cashCodeRequired(result)) setNotice(result.message);
            return;
          }
          setReceipt(result.data);
          setSummary(undefined);
          setCorrection(false);
          setNotice(result.data.reversed ? "Correction enregistrée." : "Paiement enregistré.");
        } else if (operation === "renewal" && task.kind === "renew" && plan && end) {
          const active = attempt ?? captureRenewalAttempt(plan, start);
          if (!active) return;
          if (attempt === undefined) setAttempt(active);
          const result = await renew(org, key, task.row.membershipId, active, pin);
          if (!result.ok) {
            if (!cashCodeRequired(result)) setNotice(result.message);
            return;
          }
          setSummary(result.data.receipt);
          if (result.data.receipt.paymentId) {
            setReceipt({ id: result.data.receipt.paymentId, amount: result.data.receipt.amountMinor,
              receivedAt: result.data.receipt.recordedAt, reversed: false });
          }
          setNotice("Abonnement renouvelé du " + formatSiteDate(active.startDate) + " au " + formatSiteDate(active.endDate) + ".");
        } else if (operation === "collection" && task.kind === "cash" && task.row.periodId && period) {
          const result = await collectCash(org, key, task.row.periodId, period.amount, pin);
          if (!result.ok) {
            if (!cashCodeRequired(result)) setNotice(result.message);
            return;
          }
          setReceipt(result.data);
          setSummary(undefined);
          setCorrection(false);
          setNotice(result.data.reversed ? "Correction enregistrée." : "Paiement enregistré.");
        } else { return; }
        setDone(true);
        router.refresh();
      } catch { setNotice(dialogCopy.uncertain); }
    });
  }

  const timeZone = period?.timeZone ?? workspace?.sites.find(site => site.id.toLowerCase() === summary?.site.id.toLowerCase())?.timezone ?? MOROCCO_TIME_ZONE;
  const canCollect = workspace?.canCollect && period && !receipt && !period.paymentId && ["unpaid", "overdue"].includes(period.state);
  const ready = !done && (task.kind === "code" || !!canCollect || correction || (task.kind === "renew" && !!plan && !!end));
  const title = task.kind === "code" ? dialogCopy.title : task.kind === "renew" ? "Renouveler l’abonnement" :
    correction ? "Corriger l’encaissement" : receipt ? "Reçu d’encaissement" : "Confirmer l’encaissement";
  return <Dialog.Root open onOpenChange={open => { if (!open && !pending) dismiss(); }}>
    <Dialog.Portal><Dialog.Overlay className="fixed inset-0 z-40 bg-black/70" />
      <Dialog.Content lang={task.kind === "code" && cashCodeLocale === "en" ? "en" : "fr-MA"} className="fixed inset-x-0 bottom-0 z-50 max-h-[90dvh] overflow-y-auto rounded-t-2xl border bg-card p-6 shadow-xl sm:inset-auto sm:top-1/2 sm:left-1/2 sm:w-full sm:max-w-md sm:-translate-x-1/2 sm:-translate-y-1/2 sm:rounded-2xl">
        <Dialog.Title className="text-xl font-semibold">{title}</Dialog.Title>
        <Dialog.Description className="my-2 text-sm text-muted-foreground">{task.kind === "code" ?
          dialogCopy.description :
          task.row.name + (task.row.memberNumber ? " · " + task.row.memberNumber : "") + " · " + task.row.site}</Dialog.Description>
        {task.kind === "cash" && period && <p className="my-3">Espèces · <strong>{formatMad(period.amount)}</strong><br/>
          Du {formatSiteDate(period.from)} au {formatSiteDate(new Date(Date.parse(period.until + "T00:00:00Z") - 86400000).toISOString().slice(0,10))}</p>}
        {summary && <ReceiptSummaryCard className="my-3" locale="fr" receipt={summary} timeZone={timeZone} />}
        {receipt && !summary && <p className="my-3 break-all text-sm">Reçu {receipt.id}<br/>{formatSiteDateTime(receipt.receivedAt, timeZone)}</p>}
        {workspace?.canReverse && receipt && !receipt.reversed && !correction && <Button type="button" variant="outline" onClick={() => {
          setCorrection(true); setDone(false); setNotice("");
        }}>Corriger ce règlement</Button>}
        {pinFallback && task.kind !== "code" &&
          <Button type="button" variant="outline" onClick={() => open({ kind: "code" })}>Configurer mon code de caisse</Button>}
        <form onSubmit={submit} className="mt-4 space-y-4">
          {task.kind === "code" && !done && <label className="block">{dialogCopy.password}<Input name="password" autoComplete="current-password" type="password" required /></label>}
          {task.kind === "renew" && options && !done && <>
            {options.isLate && <div className="rounded-lg border border-warning-border bg-warning/40 px-3 py-2 text-sm">
              <p>Expiré le {formatSiteDate(options.expiredOn ?? options.todayStart)} — commencer aujourd’hui ou le {formatSiteDate(options.contiguousStart)} ?</p>
              <Button type="button" variant="outline" disabled={frozen} className="mt-2" onClick={() =>
                setStart(current => current === options.todayStart ? options.contiguousStart : options.todayStart)}>
                {start === options.todayStart ? "Commencer le " + formatSiteDate(options.contiguousStart) : "Commencer aujourd’hui"}
              </Button>
            </div>}
            <label className="block">Formule<select required className={selectClass} value={planId} disabled={frozen} onChange={e => setPlan(e.target.value)}>
              <option value="">Choisir une formule</option>{options.plans.map(p => <option key={p.id} value={p.id}>{p.name} · {p.price} MAD</option>)}</select></label>
            <label className="block">Date de début<Input type="date" min={options.contiguousStart} required value={start} disabled={frozen} onChange={e=>setStart(e.target.value)} /></label>
            {end && <p>Fin de validité le <strong>{formatSiteDate(end)}</strong></p>}
          </>}
          {correction && <label className="block">Motif de correction<Input name="reason" required maxLength={500}/></label>}
          {ready && pinShown && <label className="block">{task.kind === "code" ? dialogCopy.code : "Code de caisse"}
            <Input name="pin" type="password" inputMode="numeric" pattern="[0-9]{4}" minLength={4} maxLength={4} autoComplete="off" required /></label>}
          {ready && pinShown && !hasCashPin && task.kind !== "code" &&
            <p className="text-sm text-muted-foreground">Aucun code de caisse n’est encore enregistré pour votre compte.</p>}
          {task.kind === "code" && !done && <label className="block">{dialogCopy.confirmation}<Input name="confirmation" type="password" inputMode="numeric" pattern="[0-9]{4}" maxLength={4} autoComplete="off" required /></label>}
          <p role="status" aria-live="polite">{pending ? dialogCopy.saving : notice || (task.kind !== "code" && !options && !period ? "Chargement…" : "")}</p>
          <div className="flex flex-wrap gap-2">{ready && <Button type="submit" disabled={pending}>{task.kind === "code" ? dialogCopy.save :
            task.kind === "renew" ? free ? "Confirmer la formule gratuite" : "Confirmer le renouvellement" :
              correction ? "Confirmer la correction" : "Confirmer les " + formatMad(period!.amount)}</Button>}
            <Button type="button" variant="outline" disabled={pending} onClick={dismiss}>{done || receipt && !correction ? dialogCopy.close : dialogCopy.cancel}</Button>
          </div>
        </form>
      </Dialog.Content></Dialog.Portal>
  </Dialog.Root>;
}
