"use client";

import { FeeChoice, useFeeChoice } from "./fee-choice";
import type { FeeConfirmation } from "../_lib/fee-confirmation";
import { useState } from "react";
import { formatPrice, formatSiteDate } from "@/lib/format";
import { priceFromMinor } from "../_lib/membership-payment";
import type { InsuranceConfirmation } from "../_lib/insurance-confirmation";

type ExtrasBasis = { payment: "cash" | "later" | null; amount: string; offerId?: string | undefined };

export function useInsuranceChoice(confirmation: InsuranceConfirmation | undefined, basis: ExtrasBasis, feeConfirmation?: FeeConfirmation) {
  const fee = useFeeChoice(feeConfirmation);
  const key = `${confirmation?.version ?? ""}:${feeConfirmation?.version ?? ""}`;
  const terms = `${basis.payment}:${basis.amount}:${basis.offerId ?? ""}`;
  const offered = confirmation !== undefined || feeConfirmation !== undefined;
  const [quoted, setQuoted] = useState<{ key: string; terms: string } | null>(null);
  if (offered && quoted?.key !== key) setQuoted({ key, terms });
  const outdated = offered && quoted?.key === key && quoted.terms !== terms;
  const [choice, setChoice] = useState<{ key: string; selected: boolean } | null>(null);
  const selected = confirmation ? (choice?.key === confirmation.version ? choice.selected : confirmation.insurance.selected) : false;
  const current = confirmation && selected !== confirmation.insurance.selected ? confirmation.alternative : confirmation;
  return {
    current,
    outdated, basis, fee,
    selected: (current?.insurance.selected ?? false) || fee.selected,
    insuranceSelected: current?.insurance.selected ?? false,
    fields: { ...fee.fields, includeInsurance: current?.insurance.selected ?? false, ...(current ? { insuranceVersion: current.version } : {}) },
    pick: (value: boolean) => { if (confirmation) setChoice({ key: confirmation.version, selected: value }); },
  };
}

type Extras = ReturnType<typeof useInsuranceChoice>;

function extrasTotal({ basis, insuranceSelected, current, fee }: Pick<Extras, "basis" | "insuranceSelected" | "current" | "fee">): string {
  const membershipMinor = basis.payment === "cash" && /^\d+\.\d{2}$/.test(basis.amount) ? BigInt(basis.amount.replace(".", "")) : BigInt(0);
  const base = insuranceSelected && current ? BigInt(current.quote.totalMinor) : membershipMinor;
  return priceFromMinor((base + BigInt(fee.totalMinor)).toString());
}

export function extrasSubmitLabel(choice: Pick<Extras, "basis" | "insuranceSelected" | "current" | "fee" | "outdated" | "selected">, verb = "Encaisser · "): string | null {
  if (choice.outdated && (choice.selected || choice.fee.choices.length)) return "Vérifier le nouveau total";
  return choice.selected ? verb + formatPrice(extrasTotal(choice)) : null;
}

export function InsuranceChoice({ choice, canCollect, disabled }: { choice: Extras; canCollect: boolean; disabled?: boolean }) {
  if (!choice.current && !choice.fee.choices.length) return null;
  return <>
    <InsuranceField choice={choice} canCollect={canCollect} disabled={disabled} />
    <FeeChoice choice={choice.fee} canCollect={canCollect} disabled={disabled} />
    {choice.outdated ? <p className="text-sm">Le paiement ou le prix a changé : le total sera recalculé avant l’encaissement.</p>
      : choice.selected ? <p className="text-sm">À encaisser maintenant : <strong>{formatPrice(extrasTotal(choice))}</strong></p> : null}
  </>;
}

function InsuranceField({ choice, canCollect, disabled }: { choice: Extras; canCollect: boolean; disabled?: boolean }) {
  const { current } = choice;
  if (!current) return null;
  const { insurance } = current;
  return <div className="space-y-2 rounded-lg border border-border bg-card px-3 py-3 text-sm" role="group" aria-label="Assurance">
    <p className="font-medium">Assurance · {formatPrice(priceFromMinor(insurance.priceMinor))}</p>
    <p>Du {formatSiteDate(insurance.startsOn)} {insurance.endsOn ? `au ${formatSiteDate(insurance.endsOn)}` : "à vie"}</p>
    {insurance.required ? <p>Assurance obligatoire.</p> : <label className="flex items-center gap-2">
      <input type="checkbox" checked={choice.insuranceSelected} onChange={event => choice.pick(event.target.checked)} disabled={disabled || !canCollect} />
      Ajouter l’assurance
    </label>}
    {choice.insuranceSelected && !canCollect ? <p role="alert" className="text-danger-foreground">Vous ne pouvez pas encaisser l’assurance. Demandez à un caissier autorisé.</p> : null}
  </div>;
}
