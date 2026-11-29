"use client";

import { Dialog } from "radix-ui";
import { createContext, useContext, useEffect, useState, useTransition, type FormEvent, type ReactNode } from "react";
import { useRouter } from "next/navigation";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { collectCash, configureCode, getReceipt, loadPeriod, renew, renewalOptions, reverseCash } from "./checkout-actions";
import type { Deadline } from "./contracts";

type Task = { kind: "code" } | { kind: "cash" | "renew"; row: Deadline };
type Loaded<F extends (...args: never[]) => Promise<unknown>> =
  Extract<Awaited<ReturnType<F>>, { ok: true }> extends { data: infer T } ? T : never;
type Receipt = Loaded<typeof getReceipt>;
const Open = createContext<((task: Task) => void) | null>(null);
const selectClass = "h-11 w-full rounded-lg border border-border bg-background px-3";
const frenchDate = (value: string) => value.split("-").reverse().join("/");
function money(amount: string) {
  const digits = amount.padStart(3, "0");
  return digits.slice(0, -2) + "," + digits.slice(-2) + " MAD";
}

function lastDay(start: string, months: number) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(start)) return "";
  const date = new Date(start + "T00:00:00Z");
  const day = date.getUTCDate();
  date.setUTCDate(1);
  date.setUTCMonth(date.getUTCMonth() + months + 1, 0);
  date.setUTCDate(Math.min(day, date.getUTCDate()) - 1);
  return date.toISOString().slice(0, 10);
}

export function CheckoutWorkspace({ org, children }: { org: string; children: ReactNode }) {
  const [task, setTask] = useState<Task | null>(null);
  return <Open.Provider value={setTask}>{children}{task &&
    <CheckoutDialog key={task.kind} org={org} task={task} dismiss={() => setTask(null)} />}</Open.Provider>;
}

export function CodeButton() {
  const open = useContext(Open);
  return <Button className="h-10 px-4 max-sm:h-11" type="button" variant="outline" onClick={() => open?.({ kind: "code" })}>Mon code de caisse</Button>;
}

export function RowActions({ row }: { row: Deadline }) {
  const open = useContext(Open);
  const eligible = !!row.periodId && (row.paymentState === "unpaid" || row.paymentState === "overdue");
  return <div className="flex flex-wrap items-center gap-3">
    {eligible && <label className="flex min-h-10 cursor-pointer items-center gap-2"><input type="checkbox" checked={false}
      onChange={() => open?.({ kind: "cash", row })} />Payé</label>}
    {row.paymentState === "paid" && <><input type="checkbox" checked disabled aria-label="Règlement confirmé" />
      <Button type="button" variant="outline" onClick={() => open?.({ kind: "cash", row })}>Voir le reçu</Button></>}
    {row.paymentState === "review" && <small>Période de règlement manquante</small>}
    <Button type="button" variant="outline" onClick={() => open?.({ kind: "renew", row })}>Renouveler</Button>
  </div>;
}

function CheckoutDialog({ org, task, dismiss }: { org: string; task: Task; dismiss: () => void }) {
  const router = useRouter();
  const open = useContext(Open);
  const [successor, setSuccessor] = useState<Deadline>();
  const [period, setPeriod] = useState<Loaded<typeof loadPeriod>>();
  const [options, setOptions] = useState<Loaded<typeof renewalOptions>>();
  const [receipt, setReceipt] = useState<Receipt>();
  const [correction, setCorrection] = useState(false);
  const [notice, setNotice] = useState("");
  const [done, setDone] = useState(false);
  const [pending, startTransition] = useTransition();
  const [key] = useState(() => crypto.randomUUID());
  const [planId, setPlan] = useState("");
  const [start, setStart] = useState("");
  const plan = options?.plans.find(item => item.id === planId);
  const end = plan && start ? lastDay(start, plan.months) : "";

  useEffect(() => {
    let active = true;
    async function load() {
      if (task.kind === "code") return;
      if (task.kind === "renew") {
        const result = await renewalOptions(org, task.row.membershipId);
        if (!active) return;
        if (!result.ok) return setNotice(result.message);
        setOptions(result.data);
        setStart(result.data.start);
        setPlan(result.data.plans.some(p => p.id === result.data.planId) ? result.data.planId : "");
      } else if (task.row.periodId) {
        const result = await loadPeriod(org, task.row.periodId);
        if (!active) return;
        if (!result.ok) return setNotice(result.message);
        setPeriod(result.data);
        if (result.data.paymentId) {
          const saved = await getReceipt(org, result.data.paymentId);
          if (active) {
            if (saved.ok) setReceipt(saved.data);
            else setNotice(saved.message);
          }
        }
      }
    }
    load().catch(() => { if (active) setNotice("Impossible de charger les détails. Rouvrez cette fenêtre."); });
    return () => { active = false; };
  }, [org, task]);

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (pending || done) return;
    const form = event.currentTarget;
    const data = new FormData(form);
    const pin = String(data.get("pin") ?? "");
    if (task.kind === "code" && pin !== data.get("confirmation")) { setNotice("Les deux codes sont différents."); return; }
    form.querySelectorAll<HTMLInputElement>('input[type="password"]').forEach(input => { input.value = ""; });
    setNotice("");
    startTransition(async () => {
      try {
        if (task.kind === "code") {
          const result = await configureCode(org, pin, String(data.get("password")));
          if (!result.ok) return setNotice(result.message);
          setNotice("Votre code de caisse a été enregistré.");
        } else if (task.kind === "renew" && plan) {
          const result = await renew(org, task.row.membershipId, plan.id, start, end, plan.price);
          if (!result.ok) return setNotice(result.message);
          setNotice("Abonnement renouvelé du " + frenchDate(start) + " au " + frenchDate(end) + ".");
          if (plan.price !== "0.00") setSuccessor({ ...task.row, membershipId: result.data.id, periodId: result.data.periodId,
            plan: plan.name, date: end, paymentState: "unpaid" });
        } else if (task.kind === "cash" && task.row.periodId && period) {
          const result = correction && receipt
            ? await reverseCash(org, key, receipt.id, String(data.get("reason")), pin)
            : await collectCash(org, key, task.row.periodId, period.amount, pin);
          if (!result.ok) return setNotice(result.message);
          setReceipt(result.data);
          setCorrection(false);
          setNotice(result.data.reversed ? "Correction enregistrée." : "Paiement enregistré.");
        } else { return; }
        setDone(true);
        router.refresh();
      } catch { setNotice("Réponse indisponible. Vérifiez le résultat en réessayant."); }
    });
  }

  const canCollect = period && !receipt && !period.paymentId && ["unpaid", "overdue"].includes(period.state);
  const ready = !done && (task.kind === "code" || !!canCollect || correction || (task.kind === "renew" && !!plan));
  const title = task.kind === "code" ? "Mon code de caisse" : task.kind === "renew" ? "Renouveler l’abonnement" :
    correction ? "Corriger l’encaissement" : receipt ? "Reçu d’encaissement" : "Confirmer l’encaissement";
  return <Dialog.Root open onOpenChange={open => { if (!open && !pending) dismiss(); }}>
    <Dialog.Portal><Dialog.Overlay className="fixed inset-0 z-40 bg-black/70" />
      <Dialog.Content className="fixed inset-x-0 bottom-0 z-50 max-h-[90dvh] overflow-y-auto rounded-t-2xl border bg-card p-6 shadow-xl sm:inset-auto sm:top-1/2 sm:left-1/2 sm:w-full sm:max-w-md sm:-translate-x-1/2 sm:-translate-y-1/2 sm:rounded-2xl">
        <Dialog.Title className="text-xl font-semibold">{title}</Dialog.Title>
        <Dialog.Description className="my-2 text-sm text-muted-foreground">{task.kind === "code" ?
          "Votre mot de passe Gymtrack est requis pour créer ou remplacer votre code personnel." :
          task.row.name + " · " + task.row.memberNumber + " · " + task.row.site}</Dialog.Description>
        {task.kind === "cash" && period && <p className="my-3">Espèces · <strong>{money(period.amount)}</strong><br/>
          Du {frenchDate(period.from)} au {frenchDate(new Date(Date.parse(period.until + "T00:00:00Z") - 86400000).toISOString().slice(0,10))}</p>}
        {receipt && <p className="my-3 break-all text-sm">Reçu {receipt.id}<br/>{new Date(receipt.receivedAt).toLocaleString("fr-MA")}</p>}
        {successor && <Button type="button" onClick={() => open?.({ kind: "cash", row: successor })}>Encaisser la nouvelle période</Button>}
        {receipt && !receipt.reversed && !correction && <Button type="button" variant="outline" onClick={() => {
          setCorrection(true); setDone(false); setNotice("");
        }}>Corriger ce règlement</Button>}
        <form onSubmit={submit} className="mt-4 space-y-4">
          {task.kind === "code" && !done && <label className="block">Mot de passe Gymtrack<Input name="password" autoComplete="current-password" type="password" required /></label>}
          {task.kind === "renew" && options && !done && <>
            <label className="block">Formule<select required className={selectClass} value={planId} onChange={e => setPlan(e.target.value)}>
              <option value="">Choisir une formule</option>{options.plans.map(p => <option key={p.id} value={p.id}>{p.name} · {p.price} MAD</option>)}</select></label>
            <label className="block">Date de début<Input type="date" min={options.start} required value={start} onChange={e=>setStart(e.target.value)} /></label>
            {end && <p>Fin de validité le <strong>{frenchDate(end)}</strong></p>}
          </>}
          {correction && <label className="block">Motif de correction<Input name="reason" required maxLength={500}/></label>}
          {ready && task.kind !== "renew" && <label className="block">{task.kind === "code" ? "Nouveau code à 4 chiffres" : "Code de caisse"}
            <Input name="pin" type="password" inputMode="numeric" pattern="[0-9]{4}" minLength={4} maxLength={4} autoComplete="off" required /></label>}
          {task.kind === "code" && !done && <label className="block">Confirmer le nouveau code<Input name="confirmation" type="password" inputMode="numeric" pattern="[0-9]{4}" maxLength={4} autoComplete="off" required /></label>}
          <p role="status" aria-live="polite">{pending ? "Enregistrement…" : notice || (task.kind !== "code" && !options && !period ? "Chargement…" : "")}</p>
          <div className="flex flex-wrap gap-2">{ready && <Button type="submit" disabled={pending}>{task.kind === "code" ? "Enregistrer mon code" :
            task.kind === "renew" ? "Confirmer le renouvellement" : correction ? "Confirmer la correction" : "Confirmer les " + money(period!.amount)}</Button>}
            <Button type="button" variant="outline" disabled={pending} onClick={dismiss}>{done || receipt && !correction ? "Fermer" : "Annuler"}</Button>
          </div>
        </form>
      </Dialog.Content></Dialog.Portal>
  </Dialog.Root>;
}
