"use client";

import { useState } from "react";
import { formatSiteDate } from "@/lib/format";
import { memberReference } from "@/lib/member-code";
import { Button } from "@/components/ui/button";
import { MessageButton } from "../_components/member-message/message-button";

import { receiptAmountLine, receiptLabels, receiptPeriodLine, receiptRecordedAt, receiptRenewalFrom, receiptText, type ReceiptOperation, type ReceiptSummary } from "./receipt";

export function ReceiptSummaryCard({ receipt, operation, timeZone, className }: {
  receipt: ReceiptSummary;
  operation: ReceiptOperation;
  timeZone: string;
  className?: string;
}) {
  const [copyState, setCopyState] = useState<"idle" | "copied" | "failed">("idle");
  const renewalFrom = receiptRenewalFrom(receipt, operation, timeZone);
  const text = receiptText(receipt, timeZone, operation);
  const title = receipt.exempt ? receiptLabels.freeTitle : receiptLabels.title;
  const methodLabel = receipt.exempt ? receiptLabels.free : receiptLabels.cash;
  const rows: Array<[string, string]> = [
    [receiptLabels.member, `${receipt.member.firstName} ${receipt.member.lastName} · ${memberReference(receipt.member)}`],
    [receiptLabels.site, receipt.site.name],
    [receiptLabels.plan, `${receipt.plan.name} · ${receipt.plan.durationMonths} mois`],
    [receiptLabels.period, receiptPeriodLine(receipt)],
    [receiptLabels.membershipEnds, formatSiteDate(receipt.endDate)],
    ...(renewalFrom ? [[receiptLabels.renewalFrom, formatSiteDate(renewalFrom)] as [string, string]] : []),
    [receiptLabels.amount, receiptAmountLine(receipt)],
    [receiptLabels.receipt, receipt.paymentId ?? receiptLabels.exempt],
  ];
  async function copy() {
    try {
      await navigator.clipboard.writeText(text);
      setCopyState("copied");
    } catch {
      setCopyState("failed");
    }
  }
  return <section aria-label={title} className={`rounded-xl border border-border bg-background p-4 text-sm tabular-nums ${className ?? ""}`}>
    <p className="font-semibold">{title}</p>
    <dl className="mt-2 space-y-1">
      {rows.map(([term, value]) => <div key={term} className="flex flex-wrap justify-between gap-x-4">
        <dt className="text-muted-foreground">{term}</dt>
        <dd className={term === receiptLabels.receipt ? "ml-auto text-right font-mono text-xs wrap-anywhere" : "text-right font-medium wrap-anywhere"}>{value}</dd>
      </div>)}
    </dl>
    <p className="mt-2 text-xs text-muted-foreground">{methodLabel} · {receiptRecordedAt(receipt, timeZone)}</p>
    <div className="mt-3 flex flex-wrap gap-2">
      <MessageButton
        key={receipt.paymentId ?? receipt.membershipId}
        size="operational"
        subject={{
          membershipId: receipt.membershipId,
          memberId: receipt.member.id,
          siteId: receipt.site.id,
          name: `${receipt.member.firstName} ${receipt.member.lastName}`,
          phone: receipt.member.phone,
          facts: { purpose: "receipt", paymentId: receipt.paymentId, status: "valid", startDate: receipt.startDate, endDate: receipt.endDate },
          receipt,
          operation,
          timeZone,
        }}
      >{receiptLabels.whatsapp}</MessageButton>
      <Button type="button" variant="outline" size="operational" onClick={copy}>{receiptLabels.copy}</Button>
      <p aria-live="polite" className="w-full text-sm text-muted-foreground empty:hidden">
        {copyState === "copied" ? receiptLabels.copied : copyState === "failed" ? receiptLabels.copyFailed : ""}
      </p>
    </div>
  </section>;
}
