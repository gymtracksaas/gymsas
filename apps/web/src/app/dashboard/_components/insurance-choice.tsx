"use client";

import { FeeChoice, useFeeChoice } from "./fee-choice";
import type { FeeConfirmation } from "../_lib/fee-confirmation";
import { useState } from "react";
import { formatPrice, formatSiteDate } from "@/lib/format";
import { priceFromMinor } from "../_lib/membership-payment";
import type { InsuranceConfirmation } from "../_lib/insurance-confirmation";

export function useInsuranceChoice(confirmation: InsuranceConfirmation | undefined, feeConfirmation?: FeeConfirmation) {
  const fee = useFeeChoice(feeConfirmation);
  const [choice, setChoice] = useState<{ key: string; selected: boolean } | null>(null);
  const selected = confirmation ? (choice?.key === confirmation.version ? choice.selected : confirmation.insurance.selected) : false;
  const current = confirmation && selected !== confirmation.insurance.selected ? confirmation.alternative : confirmation;
  return {
    current,
    selected: (current?.insurance.selected ?? false) || fee.selected,
    insuranceSelected: current?.insurance.selected ?? false, fee,
    fields: { ...fee.fields, includeInsurance: current?.insurance.selected ?? false, ...(current ? { insuranceVersion: current.version } : {}) },
    pick: (value: boolean) => { if (confirmation) setChoice({ key: confirmation.version, selected: value }); },
  };
}

export function extrasTotal(choice: ReturnType<typeof useInsuranceChoice>, membershipPrice: string, payment: "cash" | "later" | null) {
  const membershipMinor = payment === "cash" && /^\d+\.\d{2}$/.test(membershipPrice) ? BigInt(membershipPrice.replace(".", "")) : BigInt(0);
  const base = choice.insuranceSelected && choice.current ? BigInt(choice.current.quote.totalMinor) : membershipMinor;
  return priceFromMinor((base + BigInt(choice.fee.totalMinor)).toString());
}

export function InsuranceChoice({ choice, canCollect, disabled }: {
  choice: ReturnType<typeof useInsuranceChoice>; canCollect: boolean; disabled?: boolean;
}) {
  const current = choice.current;
  if (!current) return <FeeChoice choice={choice.fee} canCollect={canCollect} disabled={disabled} />;
  const { insurance } = current;
  return <><div className="space-y-2 rounded-lg border border-border bg-card px-3 py-3 text-sm" role="group" aria-label="Assurance">
    <p className="font-medium">Assurance · {formatPrice(priceFromMinor(insurance.priceMinor))}</p>
    <p>Du {formatSiteDate(insurance.startsOn)} {insurance.endsOn ? `au ${formatSiteDate(insurance.endsOn)}` : "à vie"}</p>
    {insurance.required ? <p>Assurance obligatoire.</p> : <label className="flex items-center gap-2">
      <input type="checkbox" checked={choice.insuranceSelected} onChange={event => choice.pick(event.target.checked)} disabled={disabled || !canCollect} />
      Ajouter l’assurance
    </label>}
    {choice.insuranceSelected && !canCollect ? <p role="alert" className="text-danger-foreground">Vous ne pouvez pas encaisser l’assurance. Demandez à un caissier autorisé.</p> : null}
    {choice.insuranceSelected ? <p>À encaisser maintenant : <strong>{formatPrice(priceFromMinor((BigInt(current.quote.totalMinor) + BigInt(choice.fee.totalMinor)).toString()))}</strong></p> : null}
  </div><FeeChoice choice={choice.fee} canCollect={canCollect} disabled={disabled} /></>;
}
