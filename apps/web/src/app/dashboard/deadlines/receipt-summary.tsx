"use client";

import { useState } from "react";
import { formatSiteDate } from "@/lib/format";
import { Button } from "@/components/ui/button";

import { receiptAmountLine, receiptLabels, receiptRecordedAt, receiptRenewalFrom, receiptText, whatsappHref, type ReceiptLocale, type ReceiptOperation, type ReceiptSummary } from "./receipt";

const labels = receiptLabels;

export function ReceiptSummaryCard({ receipt, locale, operation, timeZone, className }: {
  receipt: ReceiptSummary;
  locale: ReceiptLocale;
  operation: ReceiptOperation;
  timeZone: string;
  className?: string;
}) {
  const [copyState, setCopyState] = useState<"idle" | "copied" | "failed">("idle");
  const renewalFrom = receiptRenewalFrom(receipt, operation, timeZone);
  const text = receiptText(receipt, locale, timeZone, operation);
  const whatsapp = receipt.member.phone ? whatsappHref(receipt.member.phone, text) : "";
  const title = receipt.exempt ? labels[locale].freeTitle : labels[locale].title;
  const methodLabel = receipt.exempt ? labels[locale].free : labels[locale].cash;
  const rows: Array<[string, string]> = [
    [labels[locale].member, `${receipt.member.firstName} ${receipt.member.lastName} · ${receipt.member.memberNumber}`],
    [labels[locale].site, receipt.site.name],
    [labels[locale].plan, `${receipt.plan.name} · ${receipt.plan.durationMonths} ${locale === "fr" ? "mois" : "month(s)"}`],
    [labels[locale].period, `${formatSiteDate(receipt.startDate)} – ${formatSiteDate(receipt.endDate)}`],
    [labels[locale].membershipEnds, formatSiteDate(receipt.endDate)],
    ...(renewalFrom ? [[labels[locale].renewalFrom, formatSiteDate(renewalFrom)] as [string, string]] : []),
    [labels[locale].amount, receiptAmountLine(receipt, locale)],
    [labels[locale].receipt, receipt.paymentId ?? labels[locale].exempt],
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
        <dd className="break-all text-right font-medium">{value}</dd>
      </div>)}
    </dl>
    <p className="mt-2 text-xs text-muted-foreground">{methodLabel} · {receiptRecordedAt(receipt, locale, timeZone)}</p>
    <div className="mt-3 flex flex-wrap gap-2">
      {whatsapp ? <Button asChild size="operational"><a href={whatsapp} rel="noreferrer" target="_blank">{labels[locale].whatsapp}</a></Button> : null}
      <Button type="button" variant="outline" size="operational" onClick={copy}>{labels[locale].copy}</Button>
      <p aria-live="polite" className="w-full text-sm text-muted-foreground">
        {copyState === "copied" ? labels[locale].copied : copyState === "failed" ? labels[locale].copyFailed : ""}
      </p>
    </div>
  </section>;
}
