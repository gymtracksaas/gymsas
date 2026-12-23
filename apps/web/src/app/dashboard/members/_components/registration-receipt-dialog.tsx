"use client";

import type { ReactNode } from "react";
import { X } from "lucide-react";

import { Button } from "@/components/ui/button";
import { Dialog, DialogClose, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";
import type { ReceiptSummary } from "../../deadlines/receipt";
import { ReceiptSummaryCard } from "../../deadlines/receipt-summary";

export function formatRegisteredMemberLabel(receipt: ReceiptSummary): string {
  return `${receipt.member.firstName} ${receipt.member.lastName} · ${receipt.member.memberNumber}`;
}

export function RegistrationReceiptDialog({
  open,
  onOpenChange,
  receipt,
  timeZone,
  onReturnFocus,
  actions,
  alerts,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  receipt: ReceiptSummary;
  timeZone: string;
  onReturnFocus: () => void;
  actions: ReactNode;
  alerts?: ReactNode;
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
            <DialogTitle className="text-lg font-semibold leading-snug text-foreground">Member registered</DialogTitle>
            <DialogDescription className="text-sm text-muted-foreground break-words">
              {formatRegisteredMemberLabel(receipt)}
            </DialogDescription>
          </div>
          <DialogClose asChild>
            <Button aria-label="Close" className="shrink-0" size="icon-operational" type="button" variant="ghost">
              <X aria-hidden="true" className="size-4" />
            </Button>
          </DialogClose>
        </div>

        <ReceiptSummaryCard className="mt-4 w-full" locale="en" operation="registration" receipt={receipt} timeZone={timeZone} />

        <div className="mt-4 flex flex-col gap-2 sm:flex-row sm:flex-wrap sm:items-center">
          {actions}
        </div>
        {alerts ? <div className="mt-3 space-y-2">{alerts}</div> : null}
      </DialogContent>
    </Dialog>
  );
}
