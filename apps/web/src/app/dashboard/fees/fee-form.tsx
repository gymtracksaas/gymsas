"use client";

import { useState, useTransition, type FormEvent } from "react";
import { useRouter } from "next/navigation";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { NativeSelect } from "@/components/ui/select";
import { decimalFeePrice, feePriceText, feeSubmitLabel, type Fee } from "./contracts";
import { saveFeeAction } from "./actions";

const examples = ["Inscription", "Carte", "Casier"];

export function FeeForm({ initial, organizationId, readOnly }: { initial?: Fee; organizationId: string; readOnly: boolean }) {
  const router = useRouter();
  const [name, setName] = useState(initial?.name ?? "");
  const [price, setPrice] = useState(initial ? feePriceText(initial.priceMinor) : "");
  const [required, setRequired] = useState(initial?.required ?? false);
  const [repeatable, setRepeatable] = useState(initial?.repeatable ?? false);
  const [active, setActive] = useState(initial?.active ?? true);
  const [pending, startTransition] = useTransition();
  const [notice, setNotice] = useState<{ error: boolean; text: string } | null>(null);
  const id = initial?.id ?? "new";

  function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const priceMinor = decimalFeePrice(price);
    if (!priceMinor || !name.trim() || name.trim().length > 100) return setNotice({ error: true, text: "Le nom doit être renseigné et le prix strictement supérieur à zéro." });
    startTransition(async () => {
      const result = await saveFeeAction(organizationId, initial?.id ?? null, { name, priceMinor, required, repeatable, active });
      if (!result.ok) return setNotice({ error: true, text: result.message });
      setNotice({ error: false, text: "Frais enregistré." });
      if (initial) { setName(result.fee.name); setPrice(feePriceText(result.fee.priceMinor)); }
      else { setName(""); setPrice(""); setRequired(false); setRepeatable(false); setActive(true); }
      router.refresh();
    });
  }

  return <form onSubmit={save} aria-label={initial ? `Modifier ${initial.name}` : "Créer un frais"} className="rounded-xl border border-border bg-card p-4 space-y-4">
    <h2 className="font-semibold">{initial?.name ?? "Nouveau frais"}</h2>
    {!initial && !readOnly ? <div className="flex flex-wrap gap-2">{examples.map(example =>
      <Button type="button" key={example} variant="outline" size="operational" onClick={() => setName(example)} disabled={pending}>{example}</Button>
    )}</div> : null}
    <fieldset className="grid gap-3 sm:grid-cols-2" disabled={pending || readOnly}>
      <label htmlFor={`fee-name-${id}`} className="space-y-1 text-sm">Nom
        <Input id={`fee-name-${id}`} value={name} onChange={event => setName(event.target.value)} maxLength={100} required />
      </label>
      <label htmlFor={`fee-price-${id}`} className="space-y-1 text-sm">Prix (MAD)
        <Input id={`fee-price-${id}`} inputMode="decimal" value={price} onChange={event => setPrice(event.target.value)} required />
      </label>
      <label htmlFor={`fee-required-${id}`} className="space-y-1 text-sm">Conditions
        <NativeSelect id={`fee-required-${id}`} value={String(required)} onChange={event => setRequired(event.target.value === "true")}>
          <option value="false">Facultatif</option><option value="true">Obligatoire</option>
        </NativeSelect>
      </label>
      <label htmlFor={`fee-repeatable-${id}`} className="space-y-1 text-sm">Fréquence
        <NativeSelect id={`fee-repeatable-${id}`} value={String(repeatable)} onChange={event => setRepeatable(event.target.value === "true")}>
          <option value="false">Une seule fois</option><option value="true">Répétable</option>
        </NativeSelect>
      </label>
      {initial ? <label htmlFor={`fee-state-${id}`} className="space-y-1 text-sm">Statut
        <NativeSelect id={`fee-state-${id}`} value={String(active)} onChange={event => setActive(event.target.value === "true")}>
          <option value="true">Actif</option><option value="false">Arrêté</option>
        </NativeSelect>
      </label> : null}
    </fieldset>
    {required ? <p className="text-sm text-muted-foreground">Un frais obligatoire est ajouté au premier abonnement d’un nouveau membre inscrit dans GymTrack.</p> : null}
    {!readOnly ? <Button type="submit" size="operational" disabled={pending}>{pending ? "Enregistrement…" : feeSubmitLabel(initial?.active, active)}</Button> : null}
    {notice ? <p className={notice.error ? "text-sm text-danger-foreground" : "text-sm text-muted-foreground"} role={notice.error ? "alert" : "status"}>{notice.text}</p> : null}
  </form>;
}
