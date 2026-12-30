"use client";

import { useState } from "react";
import { formatMad } from "@/lib/format";
import type { FeeConfirmation, FeeFields } from "../_lib/fee-confirmation";

export function useFeeChoice(confirmation: FeeConfirmation | undefined) {
  const [draft, setDraft] = useState<{ version: string; quantities: Record<string, number> }>();
  const choices = confirmation?.choices ?? [];
  const quantities = draft?.version === confirmation?.version && draft ? draft.quantities
    : Object.fromEntries(choices.filter(fee => fee.required).map(fee => [fee.id, 1]));
  const selections = choices.flatMap(fee => (quantities[fee.id] ?? 0) > 0 ? [{ id: fee.id, quantity: quantities[fee.id]! }] : []);
  const totalMinor = choices.reduce((sum, fee) => sum + BigInt(quantities[fee.id] ?? 0) * BigInt(fee.priceMinor), BigInt(0)).toString();
  const fields: FeeFields = { feeSelections: selections, ...(confirmation ? { feeVersion: confirmation.version, feeAmountMinor: totalMinor } : {}) };
  return { choices, quantities, totalMinor, fields, selected: selections.length > 0,
    pick: (id: string, quantity: number) => {
      const fee = choices.find(item => item.id === id);
      if (!confirmation || !fee || !Number.isInteger(quantity) || quantity < (fee.required ? 1 : 0) || quantity > (fee.repeatable ? 999 : 1)) return;
      setDraft({ version: confirmation.version, quantities: { ...quantities, [id]: quantity } });
    },
  };
}

export function FeeFieldsInput({ fields }: { fields: FeeFields }) {
  return <>
    <input type="hidden" name="feeSelections" value={JSON.stringify(fields.feeSelections ?? [])} />
    <input type="hidden" name="feeVersion" value={fields.feeVersion ?? ""} />
    <input type="hidden" name="feeAmountMinor" value={fields.feeAmountMinor ?? ""} />
  </>;
}

export function FeeChoice({ choice, canCollect, disabled }: { choice: ReturnType<typeof useFeeChoice>; canCollect: boolean; disabled?: boolean }) {
  if (!choice.choices.length) return null;
  return <fieldset className="min-w-0 space-y-3 rounded-lg border border-border bg-card p-3 text-sm" disabled={disabled || !canCollect}>
    <legend className="px-1 font-medium">Frais</legend>
    {choice.choices.map(fee => {
      const quantity = choice.quantities[fee.id] ?? 0;
      return <div key={fee.id} className="space-y-1">
        <label className="flex min-h-11 min-w-0 items-center gap-2">
          <input type="checkbox" checked={quantity > 0} onChange={event => choice.pick(fee.id, event.target.checked ? 1 : 0)} disabled={fee.required} />
          <span className="min-w-0 break-words">{fee.name} · {formatMad(fee.priceMinor)} {fee.required ? "(obligatoire)" : ""}</span>
        </label>
        {fee.noPayment ? <p className="text-xs text-muted-foreground">Aucun paiement enregistré</p> : null}
        {fee.repeatable && quantity > 0 ? <label className="flex flex-wrap items-center gap-2">Quantité
          <input className="w-24 rounded border border-border bg-background px-2 py-2" type="number" min={1} max={999} value={quantity} onChange={event => choice.pick(fee.id, Number(event.target.value))} aria-label={`Quantité · ${fee.name}`} />
          <span>{formatMad((BigInt(quantity) * BigInt(fee.priceMinor)).toString())}</span>
        </label> : null}
      </div>;
    })}
    <p>Frais à encaisser : <strong>{formatMad(choice.totalMinor)}</strong></p>
    {!canCollect && choice.selected ? <p role="alert">Demandez à un caissier autorisé.</p> : null}
  </fieldset>;
}
