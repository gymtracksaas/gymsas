"use client";

import { useEffect, useRef, type ReactNode } from "react";
import { X } from "lucide-react";

import { Button } from "@/components/ui/button";
import { Dialog, DialogClose, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";
import { formatPrice, formatSiteDate } from "@/lib/format";
import { memberReference } from "@/lib/member-code";
import { memberFullName } from "../contracts";
import type { ReceiptSummary } from "../../deadlines/receipt";
import { ReceiptSummaryCard } from "../../deadlines/receipt-summary";

export function formatRegisteredMemberLabel(receipt: ReceiptSummary): string {
  return `${memberFullName(receipt.member)} · ${memberReference(receipt.member)}`;
}

type ReceiptProps = {
  receipt: ReceiptSummary;
  timeZone: string;
  actions: ReactNode;
  alerts?: ReactNode;
};

function ReceiptDetails({ receipt, timeZone, actions, alerts }: ReceiptProps) {
  return <>
    <ReceiptSummaryCard className="mt-3 w-full" operation="registration" receipt={receipt} timeZone={timeZone} />
    <div className="mt-4 flex flex-col gap-2 sm:flex-row sm:flex-wrap sm:items-center">{actions}</div>
    {alerts ? <div className="mt-3 space-y-2">{alerts}</div> : null}
  </>;
}

export function RegistrationReceipt(props: ReceiptProps) {
  const heading = useRef<HTMLHeadingElement>(null);
  useEffect(() => { heading.current?.focus(); }, []);
  return (
    <section className="motion-safe:animate-in motion-safe:fade-in motion-safe:duration-150">
      <h2 className="pr-10 text-xl font-semibold outline-none" ref={heading} tabIndex={-1}>Membre inscrit</h2>
      <p className="mt-1 text-sm break-words text-muted-foreground">{formatRegisteredMemberLabel(props.receipt)}</p>
      <ReceiptDetails {...props} />
    </section>
  );
}

export function UnpaidRegistration({ actions, alerts, endDate, memberName, planName, price, siteName, startDate }: {
  actions: ReactNode;
  alerts: ReactNode;
  endDate: string;
  memberName: string;
  planName: string;
  price: string;
  siteName: string;
  startDate: string;
}) {
  const heading = useRef<HTMLHeadingElement>(null);
  useEffect(() => { heading.current?.focus(); }, []);
  const free = price === "0.00";
  const facts = [
    ["Formule", planName],
    ["Paiement", free ? "Gratuit" : `Non payé · ${formatPrice(price)}`],
    ["Dates", `Du ${formatSiteDate(startDate)} au ${formatSiteDate(endDate)}`],
    ["Site", siteName],
  ] as const;
  return (
    <section className="space-y-4 motion-safe:animate-in motion-safe:fade-in motion-safe:duration-150">
      <div>
        <h2 className="pr-10 text-xl font-semibold outline-none" ref={heading} tabIndex={-1}>Membre inscrit</h2>
        <p className="mt-1 text-sm break-words text-muted-foreground">{memberName}</p>
      </div>
      <dl className="grid gap-2 rounded-xl border border-border bg-background px-4 py-3 text-sm tabular-nums sm:grid-cols-2">
        {facts.map(([label, value]) => <div key={label}><dt className="text-muted-foreground">{label}</dt><dd className="font-medium break-words">{value}</dd></div>)}
      </dl>
      {free ? null : <p className="text-sm text-muted-foreground">Aucun reçu n’est créé. Le montant reste à encaisser sur la fiche du membre.</p>}
      <div className="flex flex-col gap-2 sm:flex-row sm:flex-wrap sm:items-center">{actions}</div>
      {alerts ? <div className="space-y-2">{alerts}</div> : null}
    </section>
  );
}

export function RegistrationReceiptDialog({ open, onOpenChange, onReturnFocus, ...props }: ReceiptProps & {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onReturnFocus: () => void;
}) {
  return (
    <Dialog onOpenChange={onOpenChange} open={open}>
      <DialogContent
        onCloseAutoFocus={(event) => {
          event.preventDefault();
          onReturnFocus();
          requestAnimationFrame(() => onReturnFocus());
        }}
      >
        <div className="flex items-start justify-between gap-3">
          <div className="min-w-0 space-y-1">
            <DialogTitle className="text-lg font-semibold leading-snug text-foreground">Membre inscrit</DialogTitle>
            <DialogDescription className="text-sm text-muted-foreground break-words">
              {formatRegisteredMemberLabel(props.receipt)}
            </DialogDescription>
          </div>
          <DialogClose asChild>
            <Button aria-label="Fermer" className="shrink-0" size="icon-operational" type="button" variant="ghost">
              <X aria-hidden="true" />
            </Button>
          </DialogClose>
        </div>

        <ReceiptDetails {...props} />
      </DialogContent>
    </Dialog>
  );
}
