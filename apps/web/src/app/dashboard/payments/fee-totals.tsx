"use client";

import { useState, useTransition } from "react";
import { Button } from "@/components/ui/button";
import { formatMad } from "@/lib/format";
import { readFeeTotals, type FeeTotalPage } from "./fee-totals-action";

export function FeeTotals({ organizationId }: { organizationId: string }) {
  const [page, setPage] = useState<FeeTotalPage>();
  const [offset, setOffset] = useState(0);
  const [notice, setNotice] = useState("");
  const [pending, startTransition] = useTransition();
  function load(next: number) {
    startTransition(async () => {
      try {
        const result = await readFeeTotals(organizationId, next);
        if (!result.ok) return setNotice(result.message);
        setPage(result.data); setOffset(next); setNotice("");
      } catch { setNotice("Impossible de charger les totaux."); }
    });
  }
  return <section className="space-y-2 rounded-lg border p-3" aria-label="Totaux par frais">
    <div className="flex flex-wrap items-center justify-between gap-2">
      <h2 className="font-semibold">Totaux par frais</h2>
      <Button type="button" variant="outline" disabled={pending} onClick={() => load(offset)}>
        {pending ? "Chargement…" : page ? "Actualiser" : "Afficher les totaux"}
      </Button>
    </div>
    {page ? <>
      <p className="text-sm text-muted-foreground">Tous les sites et toutes les dates, hors paiements annulés.</p>
      {page.items.length ? page.items.map(fee => <p key={fee.id} className="flex justify-between gap-2 text-sm"><span>{fee.name}</span><strong>{formatMad(fee.totalMinor)}</strong></p>) : <p>Aucun frais encaissé.</p>}
      <div className="flex gap-2">
        {offset ? <Button type="button" disabled={pending} onClick={() => load(Math.max(0,offset - 25))}>Précédent</Button> : null}
        {page.hasMore ? <Button type="button" disabled={pending} onClick={() => load(offset + 25)}>Suivant</Button> : null}
      </div>
    </> : null}
    {notice ? <p role="alert" className="text-sm text-danger-foreground">{notice}</p> : null}
  </section>;
}
