"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { Button } from "@/components/ui/button";
import { resetStaffCashPin, setCashPinPolicy } from "./pin-actions";

const CATCH_ALL_MESSAGE = "The operation is unavailable. Check your access and try again.";

export function CashPinToggle({ organizationId, cashPinRequired }: {
  organizationId: string;
  cashPinRequired: boolean;
}) {
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const [notice, setNotice] = useState("");
  function toggle() {
    if (pending) return;
    const next = !cashPinRequired;
    startTransition(async () => {
      try {
        const result = await setCashPinPolicy(organizationId, next);
        if (!result.ok) return setNotice(result.message);
        setNotice(result.data.cashPinRequired === next
          ? next ? "Cash collections now require the 4-digit PIN." : "Cash collections no longer require a PIN."
          : "The setting changed elsewhere. Reload Staff to see the current state.");
        router.refresh();
      } catch {
        setNotice(CATCH_ALL_MESSAGE);
      }
    });
  }
  return (
    <div className="flex min-w-0 flex-col items-start gap-2">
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
  const router = useRouter();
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
        router.refresh();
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
