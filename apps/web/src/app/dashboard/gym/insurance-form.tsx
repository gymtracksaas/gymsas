"use client";

import { useState, type FormEvent } from "react";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { currentSessionRevision } from "@/lib/auth/session-revision";
import { markDashboardDataChanged } from "@/lib/view-data/route-freshness";
import { insurancePriceMinor, type InsuranceSettings } from "./contracts";
import { saveInsuranceAction } from "./actions";

const examples = {
  once: "Payée le 15 mars 2027 : valable à vie.",
  yearly: "Début le 15 mars 2027 : valable jusqu’au 14 mars 2028 inclus.",
  calendar: "Payée le 15 mars 2027 : valable jusqu’au 31 décembre 2027 inclus.",
};

function amountInput(minor: string | null): string {
  if (minor === null) return "";
  const digits = minor.padStart(3, "0");
  return `${digits.slice(0, -2)}.${digits.slice(-2)}`;
}

export function InsuranceForm({ initial, organizationId, readOnly }: {
  initial: InsuranceSettings; organizationId: string; readOnly: boolean;
}) {
  const [settings, setSettings] = useState(initial);
  const [saved, setSaved] = useState(initial);
  const [price, setPrice] = useState(amountInput(initial.priceMinor));
  const [pending, setPending] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [uncertain, setUncertain] = useState(false);
  const dirty = JSON.stringify(settings) !== JSON.stringify(saved) || price !== amountInput(saved.priceMinor);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (pending || readOnly || uncertain || !dirty) return;
    const minor = insurancePriceMinor(price);
    if ((settings.enabled || price.trim() !== "") && minor === null) {
      setError("Le prix doit être strictement supérieur à 0 MAD (deux décimales maximum).");
      return;
    }
    const revision = currentSessionRevision();
    setPending(true);
    setError(null);
    setNotice(null);
    try {
      const result = await saveInsuranceAction(organizationId, { ...settings, priceMinor: minor });
      if (revision !== currentSessionRevision()) return;
      if (!result.ok) {
        setError(result.message);
        if (result.uncertain) setUncertain(true);
        return;
      }
      setSaved(result.settings);
      setSettings(result.settings);
      setPrice(amountInput(result.settings.priceMinor));
      setNotice("Les réglages de l’assurance ont été enregistrés.");
      markDashboardDataChanged({ sessionRevision: revision, organizationId });
    } catch {
      setError("Enregistrement incertain. Rechargez la page avant de réessayer.");
      setUncertain(true);
    } finally {
      setPending(false);
    }
  }

  return (
    <Card role="region" aria-labelledby="insurance-heading" className="rounded-2xl p-5 sm:p-6">
      <form className="flex flex-col gap-4" noValidate onSubmit={submit}>
        <div>
          <h2 id="insurance-heading" className="text-base font-semibold">Assurance</h2>
          <p className="text-sm text-muted-foreground">Une assurance pour tous les sites de votre salle.</p>
        </div>
        <fieldset className="flex flex-col gap-4" disabled={readOnly || pending || uncertain}>
          <Label className="flex min-h-11 items-center gap-3">
            <input type="checkbox" checked={settings.enabled} onChange={(event) => {
              if (event.target.checked) setSettings({ ...settings, enabled: true });
              else {
                setSettings({ ...saved, enabled: false });
                setPrice(amountInput(saved.priceMinor));
                setError(null);
              }
            }} />
            Activer l’assurance
          </Label>
          {settings.enabled ? <>
            <div className="flex flex-col gap-2">
              <Label htmlFor="insurance-kind">Type d’assurance</Label>
              <select id="insurance-kind" className="border-input bg-background min-h-11 rounded-md border px-3 text-sm" value={settings.kind} onChange={(event) => {
                const kind = event.target.value;
                if (kind === "once" || kind === "yearly" || kind === "calendar") setSettings({ ...settings, kind });
              }}>
                <option value="once">Une seule fois</option>
                <option value="yearly">12 mois</option>
                <option value="calendar">Année civile</option>
              </select>
              <p className="text-sm text-muted-foreground">{examples[settings.kind]}</p>
            </div>
            <div className="flex flex-col gap-2">
              <Label htmlFor="insurance-price">Prix (MAD)</Label>
              <Input id="insurance-price" inputMode="decimal" className="min-h-11" value={price} onChange={(event) => setPrice(event.target.value)} aria-describedby="insurance-price-hint" />
              <p id="insurance-price-hint" className="text-sm text-muted-foreground">Strictement supérieur à 0 MAD.</p>
            </div>
            <div className="flex flex-col gap-2">
              <Label htmlFor="insurance-required">Conditions</Label>
              <select id="insurance-required" className="border-input bg-background min-h-11 rounded-md border px-3 text-sm" value={settings.required ? "required" : "optional"} onChange={(event) => setSettings({ ...settings, required: event.target.value === "required" })}>
                <option value="optional">Facultative</option>
                <option value="required">Obligatoire</option>
              </select>
            </div>
          </> : <p className="text-sm text-muted-foreground">L’assurance est désactivée. Les assurances déjà payées sont conservées.</p>}
        </fieldset>
        <p className="text-sm text-muted-foreground">Les changements s’appliquent uniquement aux prochains paiements.</p>
        {error ? <p role="alert" className="text-sm text-destructive">{error}</p> : null}
        {notice ? <p role="status" className="text-sm">{notice}</p> : null}
        {!readOnly ? <Button type="submit" className="min-h-11 self-start" disabled={!dirty || pending || uncertain}>{pending ? "Enregistrement…" : "Confirmer les réglages"}</Button> : null}
      </form>
    </Card>
  );
}
