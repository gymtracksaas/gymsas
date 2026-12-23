"use client";

import { Button } from "@/components/ui/button";
import { useState } from "react";
import { ledgerRangeDates, ledgerRanges, type LedgerRange } from "./ledger-date-period";

function applyRange(form: HTMLFormElement | null, range: LedgerRange) {
  const from = form?.elements.namedItem("receivedFrom");
  const to = form?.elements.namedItem("receivedTo");
  if (!(from instanceof HTMLInputElement) || !(to instanceof HTMLInputElement)) return;
  const dates = ledgerRangeDates(range);
  from.value = dates.from;
  to.value = dates.to;
  form?.requestSubmit();
}

export function LedgerShortcuts({ appliedFrom, appliedTo }: { appliedFrom: string; appliedTo: string }) {
  const [lastSelected, setLastSelected] = useState<LedgerRange | null>(null);
  const matches = (range: LedgerRange) => {
    const dates = ledgerRangeDates(range);
    return appliedFrom === dates.from && appliedTo === dates.to;
  };
  const active = lastSelected && matches(lastSelected) ? lastSelected : ledgerRanges.find(matches);
  return <div className="flex flex-wrap gap-2">
    {ledgerRanges.map(range => (
      <Button key={range} type="button" variant={active === range ? "secondary" : "outline"} aria-pressed={active === range} onClick={event => { setLastSelected(range); applyRange(event.currentTarget.form, range); }}>
        {range}
      </Button>
    ))}
  </div>;
}
