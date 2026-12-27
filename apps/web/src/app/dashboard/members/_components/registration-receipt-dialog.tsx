"use client";

import { useEffect, useRef, type ReactNode } from "react";
import { X } from "lucide-react";

import { Button } from "@/components/ui/button";
import { Dialog, DialogClose, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";
import { memberReference } from "@/lib/member-code";
import type { ReceiptSummary } from "../../deadlines/receipt";
import { ReceiptSummaryCard } from "../../deadlines/receipt-summary";

export function formatRegisteredMemberLabel(receipt: ReceiptSummary): string {
  return `${receipt.member.firstName} ${receipt.member.lastName} · ${memberReference(receipt.member)}`;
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
