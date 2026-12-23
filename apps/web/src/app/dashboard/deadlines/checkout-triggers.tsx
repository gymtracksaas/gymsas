"use client";

import { Button } from "@/components/ui/button";
import { cashCodeCopy } from "./cash-code-copy";
import type { CheckoutTask, RenewalTarget } from "./checkout-capabilities";
import { useCheckoutWorkspace } from "./checkout-workspace";
import type { Deadline } from "./contracts";

export function CodeButton() {
  const workspace = useCheckoutWorkspace();
  if (!workspace?.canCollect) return null;
  return <Button className="max-sm:h-11" size="standard" type="button" variant="outline" onClick={event => workspace.open({ kind: "code" }, event.currentTarget)}>
    {cashCodeCopy[workspace.cashCodeLocale].title}
  </Button>;
}

export function RenewButton({ membership, className }: { membership: RenewalTarget; className?: string }) {
  const workspace = useCheckoutWorkspace();
  if (!workspace?.canRenew) return null;
  return <Button type="button" size="operational" variant="outline" className={className} onClick={event => workspace.open({ kind: "renew", row: membership }, event.currentTarget)}>Renouveler</Button>;
}

export function PeriodCashButton({ target, paymentState }: { target: Extract<CheckoutTask, { kind: "cash" }>["row"]; paymentState: Deadline["paymentState"] }) {
  const workspace = useCheckoutWorkspace();
  if (!workspace || !target.periodId) return null;
  if (workspace.canCollect && (paymentState === "unpaid" || paymentState === "overdue")) {
    return <Button type="button" size="operational" onClick={event => workspace.open({ kind: "cash", row: target }, event.currentTarget)}>Encaisser</Button>;
  }
  if (paymentState === "paid" && workspace.canViewReceipts) {
    return <Button type="button" size="operational" variant="outline" onClick={event => workspace.open({ kind: "cash", row: target }, event.currentTarget)}>Voir le reçu</Button>;
  }
  return null;
}

export function RowActions({ row }: { row: Deadline }) {
  const workspace = useCheckoutWorkspace();
  if (!workspace) return null;
  return <div className="flex flex-wrap items-center gap-3">
    <PeriodCashButton paymentState={row.paymentState}
      target={{ membershipId: row.membershipId, periodId: row.periodId, name: row.name, memberNumber: row.memberNumber, site: row.site }} />
    {row.paymentState === "review" && <small>Période de règlement manquante</small>}
    {workspace.canRenew && <RenewButton membership={{ membershipId: row.membershipId, name: row.name, memberNumber: row.memberNumber, site: row.site }} />}
  </div>;
}
