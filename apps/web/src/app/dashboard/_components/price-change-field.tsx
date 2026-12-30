"use client";

import { useEffect, useId, useRef } from "react";
import { Button } from "@/components/ui/button";
import { FieldLabel, operationalFieldClass } from "@/components/ui/field";
import { cn } from "@/lib/utils";
import { PRICE_REASON_LIMIT, type PriceDraft } from "../_lib/price-change";

export function PriceChangeField({ disabled = false, draft, onChange, problem }: {
  disabled?: boolean;
  draft: PriceDraft | null;
  onChange: (draft: PriceDraft | null) => void;
  problem: string | null;
}) {
  const id = useId();
  const open = draft !== null;
  const moveFocus = useRef(false);
  const button = useRef<HTMLButtonElement>(null);
  const price = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (!moveFocus.current) return;
    moveFocus.current = false;
    (open ? price.current : button.current)?.focus();
  }, [open]);

  function toggle() {
    moveFocus.current = true;
    onChange(open ? null : { price: "", reason: "" });
  }

  if (!draft) {
    return <Button disabled={disabled} onClick={toggle} ref={button} size="operational" type="button" variant="outline">Modifier le prix</Button>;
  }
  return <fieldset className="space-y-3 rounded-xl border border-border p-4" disabled={disabled}>
    <legend className="px-1 text-sm font-medium text-foreground">Modifier le prix</legend>
    <div className="space-y-1.5">
      <FieldLabel htmlFor={`${id}-price`}>Prix final (MAD)</FieldLabel>
      <input
        aria-describedby={`${id}-problem`}
        aria-invalid={problem ? true : undefined}
        autoComplete="off"
        className={operationalFieldClass}
        id={`${id}-price`}
        inputMode="decimal"
        maxLength={16}
        name="finalPrice"
        onChange={(event) => onChange({ ...draft, price: event.target.value })}
        ref={price}
        required
        value={draft.price}
      />
      <p aria-live="polite" className="text-sm text-danger-foreground empty:sr-only" id={`${id}-problem`}>{problem}</p>
    </div>
    <div className="space-y-1.5">
      <FieldLabel htmlFor={`${id}-reason`}>Motif</FieldLabel>
      <textarea
        aria-describedby={`${id}-hint`}
        className={cn(operationalFieldClass, "block h-auto min-h-20 resize-y py-2")}
        id={`${id}-reason`}
        maxLength={PRICE_REASON_LIMIT}
        name="priceReason"
        onChange={(event) => onChange({ ...draft, reason: event.target.value })}
        required
        rows={2}
        value={draft.reason}
      />
      <p className="text-sm text-muted-foreground" id={`${id}-hint`}>Obligatoire. Le propriétaire le voit dans l’historique, pas le membre. Le prochain renouvellement garde le prix normal.</p>
    </div>
    <Button disabled={disabled} onClick={toggle} size="operational" type="button" variant="outline">Garder le prix normal</Button>
  </fieldset>;
}
