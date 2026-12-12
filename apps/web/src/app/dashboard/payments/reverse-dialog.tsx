"use client";

import dynamic from "next/dynamic";
import { createContext, useContext, useState, type ReactNode } from "react";
import { Button } from "@/components/ui/button";

const ReversePaymentDialog = dynamic(() => import("./reverse-payment-dialog"), {
  ssr: false,
  loading: () => <p className="fixed right-4 bottom-4 z-50 rounded-lg border border-border bg-card px-4 py-2 shadow-lg" role="status" lang="fr-MA">Chargement…</p>,
});

type PaymentSelection = { paymentId: string; amountMinor: string };
export type ReversalSelection = PaymentSelection & { trigger: HTMLButtonElement };

const OpenReversal = createContext<((selection: ReversalSelection) => void) | null>(null);

export function ReversePaymentController({ organizationId, cashPinRequired, hasCashPin, children }: {
  organizationId: string;
  cashPinRequired: boolean;
  hasCashPin: boolean;
  children: ReactNode;
}) {
  const [selection, setSelection] = useState<ReversalSelection | null>(null);
  return (
    <OpenReversal.Provider value={setSelection}>
      {children}
      {selection && <ReversePaymentDialog {...selection} organizationId={organizationId} cashPinRequired={cashPinRequired} hasCashPin={hasCashPin} onClose={() => setSelection(null)} />}
    </OpenReversal.Provider>
  );
}

export function ReversePaymentTrigger({ paymentId, amountMinor }: PaymentSelection) {
  const open = useContext(OpenReversal);
  return (
    <Button aria-haspopup="dialog" className="h-9 px-3 text-sm max-sm:h-11" type="button" variant="outline"
      onClick={event => open?.({ paymentId, amountMinor, trigger: event.currentTarget })}>
      Corriger
    </Button>
  );
}
