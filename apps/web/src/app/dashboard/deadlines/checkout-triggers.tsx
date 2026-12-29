"use client";

import { Button } from "@/components/ui/button";
import { cashCodeCopy } from "./cash-code-copy";
import type { CheckoutTask, RenewalTarget, SettlementTarget } from "./checkout-capabilities";
import { useCheckoutWorkspace } from "./checkout-workspace";
import type { Deadline } from "./contracts";

export function CodeButton() {
  const workspace = useCheckoutWorkspace();
  if (!workspace?.canCollect) return null;
  return <Button size="operational" type="button" variant="outline" onClick={event => workspace.open({ kind: "code" }, event.currentTarget)}>
    {cashCodeCopy.title}
  </Button>;
}

export function RenewButton({ membership, className, variant = "outline" }: { membership: RenewalTarget; className?: string; variant?: "default" | "outline" }) {
  const workspace = useCheckoutWorkspace();
  if (!workspace?.canRenew) return null;
  return <Button type="button" size="operational" variant={variant} className={className} onClick={event => workspace.open({ kind: "renew", row: membership }, event.currentTarget)}>Renouveler</Button>;
}

export function PeriodCollectButton({ target, label = "Encaisser" }: {
  target: Extract<CheckoutTask, { kind: "cash" }>["row"];
  label?: string;
}) {
  const workspace = useCheckoutWorkspace();
  if (!workspace?.canCollect || !target.periodId) return null;
  return <Button type="button" size="operational" onClick={event => workspace.open({ kind: "cash", row: target }, event.currentTarget)}>{label}</Button>;
}

export function SettlementButton({ target, label = "Encaisser ou Non payé" }: { target: SettlementTarget; label?: string }) {
  const workspace = useCheckoutWorkspace();
  if (!workspace?.canSettle) return null;
  return <Button type="button" size="operational" onClick={event => workspace.open({ kind: "settle", row: target }, event.currentTarget)}>{label}</Button>;
}

export function PeriodCashButton({ target, paymentState }: { target: Extract<CheckoutTask, { kind: "cash" }>["row"]; paymentState: Deadline["paymentState"] }) {
  const workspace = useCheckoutWorkspace();
  if (!workspace || !target.periodId) return null;
  if (workspace.canCollect && (paymentState === "unpaid" || paymentState === "overdue")) {
    return <PeriodCollectButton target={target} />;
  }
  if (paymentState === "paid" && workspace.canViewReceipts) {
    return <Button type="button" size="operational" variant="outline" onClick={event => workspace.open({ kind: "cash", row: target }, event.currentTarget)}>Voir le reçu</Button>;
  }
  return null;
}

export function RowActions({ row }: { row: Deadline }) {
  const workspace = useCheckoutWorkspace();
  if (!workspace) return null;
  return <div className="flex flex-wrap items-center gap-2 sm:flex-nowrap">
    <PeriodCashButton paymentState={row.paymentState}
      target={{ membershipId: row.membershipId, periodId: row.periodId, name: row.name, memberCode: row.memberCode, memberNumber: row.memberNumber, phone: row.phone, site: row.site }} />
    {row.paymentState === "review" && !row.imported && <SettlementButton target={{ membershipId: row.membershipId, memberId: row.memberId, name: row.name, memberCode: row.memberCode, memberNumber: row.memberNumber, phone: row.phone, site: row.site }} />}
    {workspace.canRenew && <RenewButton membership={{ memberId: row.memberId, membershipId: row.membershipId, name: row.name, memberCode: row.memberCode, memberNumber: row.memberNumber, site: row.site }} />}
  </div>;
}
