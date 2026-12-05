"use client";

import { Button } from "@/components/ui/button";
import { cashCodeCopy } from "./cash-code-copy";
import type { CheckoutTask, RenewalTarget } from "./checkout-capabilities";
import { useCheckoutWorkspace } from "./checkout-workspace";
import type { Deadline } from "./contracts";

export function CodeButton() {
  const workspace = useCheckoutWorkspace();
  if (!workspace?.canCollect) return null;
  return <Button className="h-10 px-4 max-sm:h-11" type="button" variant="outline" onClick={() => workspace.open({ kind: "code" })}>
    {cashCodeCopy[workspace.cashCodeLocale].title}
  </Button>;
}

export function RenewButton({ membership, className }: { membership: RenewalTarget; className?: string }) {
  const workspace = useCheckoutWorkspace();
  if (!workspace?.canRenew) return null;
  return <Button type="button" variant="outline" className={className} onClick={() => workspace.open({ kind: "renew", row: membership })}>Renouveler</Button>;
}

export function RowActions({ row }: { row: Deadline }) {
  const workspace = useCheckoutWorkspace();
  if (!workspace) return null;
  const target: Extract<CheckoutTask, { kind: "cash" }>["row"] = { membershipId: row.membershipId, periodId: row.periodId, name: row.name, memberNumber: row.memberNumber, site: row.site };
  const collectible = workspace.canCollect && !!row.periodId && (row.paymentState === "unpaid" || row.paymentState === "overdue");
  return <div className="flex flex-wrap items-center gap-3">
    {collectible && <label className="flex min-h-10 cursor-pointer items-center gap-2"><input type="checkbox" checked={false}
      onChange={() => workspace.open({ kind: "cash", row: target })} />Payé</label>}
    {workspace.canViewReceipts && row.paymentState === "paid" && <><input type="checkbox" checked disabled aria-label="Règlement confirmé" />
      <Button type="button" variant="outline" onClick={() => workspace.open({ kind: "cash", row: target })}>Voir le reçu</Button></>}
    {row.paymentState === "review" && <small>Période de règlement manquante</small>}
    {workspace.canRenew && <RenewButton membership={{ membershipId: row.membershipId, name: row.name, memberNumber: row.memberNumber, site: row.site }} />}
  </div>;
}
