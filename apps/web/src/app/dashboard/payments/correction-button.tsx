"use client";

import { Button } from "@/components/ui/button";
import type { CorrectionTarget } from "../deadlines/checkout-capabilities";
import { useCheckoutWorkspace } from "../deadlines/checkout-workspace";

export function CorrectionButton({ paymentId, receiptNumber, amountMinor, cancelled }: CorrectionTarget) {
  const workspace = useCheckoutWorkspace();
  if (!workspace?.canReverse) return null;
  return (
    <Button aria-haspopup="dialog" className="h-9 px-3 text-sm max-sm:h-11" type="button" variant="outline"
      onClick={event => workspace.correct({ paymentId, receiptNumber, amountMinor, cancelled }, event.currentTarget)}>
      {cancelled ? "Voir la correction" : "Corriger"}
    </Button>
  );
}
