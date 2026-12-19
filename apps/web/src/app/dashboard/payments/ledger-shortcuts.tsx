"use client";

import { Button } from "@/components/ui/button";
import { MOROCCO_TIME_ZONE } from "@/lib/format";

function applyRange(form: HTMLFormElement | null, range: string) {
  const from = form?.elements.namedItem("receivedFrom");
  const to = form?.elements.namedItem("receivedTo");
  if (!(from instanceof HTMLInputElement) || !(to instanceof HTMLInputElement)) return;
  const today = new Intl.DateTimeFormat("sv-SE", { timeZone: MOROCCO_TIME_ZONE }).format(new Date());
  const start = new Date(today + "T00:00:00Z");
  if (range === "Hier") start.setUTCDate(start.getUTCDate() - 1);
  if (range === "Cette semaine") start.setUTCDate(start.getUTCDate() - (start.getUTCDay() + 6) % 7);
  if (range === "Ce mois") start.setUTCDate(1);
  from.value = start.toISOString().slice(0, 10);
  to.value = range === "Hier" ? from.value : today;
}

export function LedgerShortcuts() {
  return <div className="flex flex-wrap gap-2">
    {["Aujourd’hui", "Hier", "Cette semaine", "Ce mois"].map(range => (
      <Button key={range} type="button" variant="outline" onClick={event => applyRange(event.currentTarget.form, range)}>
        {range}
      </Button>
    ))}
  </div>;
}
