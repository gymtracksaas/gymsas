"use client";

import { allowedPaymentChoices, freePlanPaymentChoice, parsePaymentChoice, paymentChoiceLabel, type PaymentChoice } from "../_lib/membership-payment";

export function PaymentChoiceField({
  canCollect,
  disabled = false,
  free,
  legend = "Paiement",
  name = "payment",
  onChange,
  value,
}: {
  canCollect: boolean;
  disabled?: boolean;
  free: boolean;
  legend?: string;
  name?: string;
  onChange: (choice: PaymentChoice) => void;
  value: PaymentChoice | null;
}) {
  if (free) return <input name={name} type="hidden" value={value ?? freePlanPaymentChoice(canCollect)} />;
  return <fieldset className="space-y-2" disabled={disabled}>
    <legend className="text-sm font-medium text-foreground">{legend}</legend>
    <div className="grid gap-2 sm:grid-cols-2">
      {allowedPaymentChoices(canCollect).map((choice) => <label
        className="flex min-h-11 cursor-pointer items-center gap-3 rounded-lg border border-border bg-background px-3 text-sm font-medium text-foreground has-[:checked]:border-primary has-[:checked]:bg-primary/5"
        key={choice}
      >
        <input
          checked={value === choice}
          className="size-5 shrink-0 accent-primary"
          disabled={disabled}
          name={name}
          onChange={(event) => {
            const next = parsePaymentChoice(event.target.value);
            if (next) onChange(next);
          }}
          required
          type="radio"
          value={choice}
        />
        <span>{paymentChoiceLabel(choice)}</span>
      </label>)}
    </div>
  </fieldset>;
}
