"use client";

import { useState, useTransition } from "react";
import { Button } from "@/components/ui/button";
import { resetStaffCashPin, setCashPinPolicy } from "./pin-actions";

const CATCH_ALL_MESSAGE = "The operation is unavailable. Check your access and try again.";

export function CashPinToggle({ organizationId, cashPinRequired: initialRequired }: {
  organizationId: string;
  cashPinRequired: boolean;
}) {
  const [prevInitial, setPrevInitial] = useState(initialRequired);
  const [cashPinRequired, setCashPinRequired] = useState(initialRequired);
  if (prevInitial !== initialRequired) {
    setPrevInitial(initialRequired);
    setCashPinRequired(initialRequired);
  }
  const [pending, startTransition] = useTransition();
  const [notice, setNotice] = useState("");
  function toggle() {
    if (pending) return;
    const next = !cashPinRequired;
    startTransition(async () => {
      try {
        const result = await setCashPinPolicy(organizationId, next);
        if (!result.ok) return setNotice(result.message);
        setCashPinRequired(result.data.cashPinRequired);
        setNotice(result.data.cashPinRequired === next
          ? next ? "Cash collections now require the 4-digit PIN." : "Cash collections no longer require a PIN."
          : "The setting changed elsewhere. This page now shows the current state.");
      } catch {
        setNotice(CATCH_ALL_MESSAGE);
      }
    });
  }
  return (
    <div className="flex min-w-0 flex-col items-start gap-3">
      <p className="text-sm leading-relaxed text-muted-foreground">
        {cashPinRequired
          ? "Cash collections and corrections currently require the collector's personal 4-digit PIN. Staff without a configured PIN are asked to set one first."
          : "Cash collections do not require a PIN. Turn the PIN on so every collector must confirm their personal 4-digit code."}
      </p>
      <Button className="min-h-11" disabled={pending} type="button" variant="outline" onClick={toggle}>
        {cashPinRequired ? "Turn payment PIN off" : "Turn payment PIN on"}
      </Button>
      <p aria-live="polite" role="status" className="text-sm text-muted-foreground">
        {pending ? "Saving…" : notice}
      </p>
    </div>
  );
}

export function ResetCashPinButton({ organizationId, staffMembershipId }: {
  organizationId: string;
  staffMembershipId: string;
}) {
  const [armed, setArmed] = useState(false);
  const [pending, startTransition] = useTransition();
  const [notice, setNotice] = useState("");
  function reset() {
    if (pending) return;
    startTransition(async () => {
      try {
        const result = await resetStaffCashPin(organizationId, staffMembershipId);
        if (!result.ok) return setNotice(result.message);
        setArmed(false);
        setNotice("The cash PIN was reset. The staff member can configure a new one with their password.");
      } catch {
        setNotice(CATCH_ALL_MESSAGE);
      }
    });
  }
  return (
    <div className="flex min-w-0 flex-col items-start gap-2">
      <div className="flex min-w-0 flex-wrap items-center gap-2">
        {armed ? (
          <>
            <Button className="min-h-11" disabled={pending} type="button" variant="destructive" onClick={reset}>
              Confirm reset
            </Button>
            <Button className="min-h-11" disabled={pending} type="button" variant="outline" onClick={() => setArmed(false)}>
              Cancel
            </Button>
          </>
        ) : (
          <Button className="min-h-11" disabled={pending} type="button" variant="outline" onClick={() => { setNotice(""); setArmed(true); }}>
            Reset cash PIN
          </Button>
        )}
      </div>
      <p aria-live="polite" role="status" className="text-sm text-muted-foreground">
        {pending ? "Resetting…" : notice}
      </p>
    </div>
  );
}
