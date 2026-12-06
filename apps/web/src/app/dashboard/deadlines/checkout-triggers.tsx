"use client";

import { Button } from "@/components/ui/button";
import { cashCodeCopy } from "./cash-code-copy";
import type { CheckoutTask, RenewalTarget } from "./checkout-capabilities";
import { useCheckoutWorkspace } from "./checkout-workspace";
import type { Deadline } from "./contracts";

export function CodeButton() {
  const workspace = useCheckoutWorkspace();
  if (!workspace?.canCollect) return null;
  return <Button className="max-sm:h-11" size="standard" type="button" variant="outline" onClick={() => workspace.open({ kind: "code" })}>
    {cashCodeCopy[workspace.cashCodeLocale].title}
  </Button>;
}

export function RenewButton({ membership, className }: { membership: RenewalTarget; className?: string }) {
  const workspace = useCheckoutWorkspace();
  if (!workspace?.canRenew) return null;
  return <Button type="button" size="operational" variant="outline" className={className} onClick={() => workspace.open({ kind: "renew", row: membership })}>Renouveler</Button>;
}

export function RowActions({ row }: { row: Deadline }) {
  const workspace = useCheckoutWorkspace();
  if (!workspace) return null;
  const target: Extract<CheckoutTask, { kind: "cash" }>["row"] = { membershipId: row.membershipId, periodId: row.periodId, name: row.name, memberNumber: row.memberNumber, site: row.site };
  const collectible = workspace.canCollect && !!row.periodId && (row.paymentState === "unpaid" || row.paymentState === "overdue");
  return <div className="flex flex-wrap items-center gap-3">
    {collectible && (
      <Button type="button" size="operational" onClick={() => workspace.open({ kind: "cash", row: target })}>Encaisser</Button>
    )}
    {row.paymentState === "paid" && workspace.canViewReceipts && row.periodId && (
      <Button type="button" size="operational" variant="outline" onClick={() => workspace.open({ kind: "cash", row: target })}>Voir le reçu</Button>
    )}
    {row.paymentState === "review" && <small>Période de règlement manquante</small>}
    {workspace.canRenew && <RenewButton membership={{ membershipId: row.membershipId, name: row.name, memberNumber: row.memberNumber, site: row.site }} />}
  </div>;
}
