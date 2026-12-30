import type { Ref } from "react";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";

export function InsurancePriceField({ error, inputRef, onChange, value }: {
  error: string | null; inputRef?: Ref<HTMLInputElement>; onChange: (value: string) => void; value: string;
}) {
  return (
    <div className="flex flex-col gap-2">
      <Label htmlFor="insurance-price">Prix (MAD)</Label>
      <Input
        aria-describedby={error ? "insurance-price-error" : "insurance-price-hint"}
        aria-invalid={error ? true : undefined}
        className="min-h-11"
        id="insurance-price"
        inputMode="decimal"
        onChange={(event) => onChange(event.target.value)}
        ref={inputRef}
        value={value}
      />
      {error
        ? <p className="text-sm text-destructive" id="insurance-price-error" role="alert">{error}</p>
        : <p className="text-sm text-muted-foreground" id="insurance-price-hint">Strictement supérieur à 0 MAD.</p>}
    </div>
  );
}
