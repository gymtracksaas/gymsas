"use client";

import { useRef, useState, useSyncExternalStore, useTransition } from "react";
import { useRouter } from "next/navigation";

import { Button } from "@/components/ui/button";
import { MOROCCO_TIME_ZONE } from "@/lib/format";
import type { ReceiptSummary } from "../../deadlines/receipt";
import { lookupRegistrationReceiptAction } from "../actions";
import { memberDetailHref } from "../contracts";
import { acknowledgeRegistrationAttempt, readRegistrationAttempt } from "../register-attempt";
import { formatRegisteredMemberLabel, RegistrationReceiptDialog } from "./registration-receipt-dialog";

const subscribeHydration = () => () => {};

export function PendingRegistrationReceipt({ attemptScope, organizationId, sites }: {
  attemptScope: string;
  organizationId: string;
  sites: Array<{ id: string; timezone: string }>;
}) {
  const router = useRouter();
  const viewReceiptRef = useRef<HTMLButtonElement>(null);
  const hydrated = useSyncExternalStore(subscribeHydration, () => true, () => false);
  const key = hydrated
    ? (() => {
        try {
          return readRegistrationAttempt(window.sessionStorage, attemptScope) ?? null;
        } catch {
          return null;
        }
      })()
    : null;
  const [result, setResult] = useState<Awaited<ReturnType<typeof lookupRegistrationReceiptAction>> | null>(null);
  const [openedForReceipt, setOpenedForReceipt] = useState<ReceiptSummary | null>(null);
  const [receiptOpen, setReceiptOpen] = useState(false);
  const [error, setError] = useState(false);
  const [pending, startTransition] = useTransition();

  if (!key) return null;
  const attemptKey = key;
  const receipt = result?.status === "found" ? result.receipt : null;
  if (receipt && openedForReceipt !== receipt) {
    setOpenedForReceipt(receipt);
    setReceiptOpen(true);
  }

  function acknowledge() {
    if (!receipt) return;
    try {
      if (acknowledgeRegistrationAttempt(window.sessionStorage, attemptScope, attemptKey)) {
        router.push(memberDetailHref(receipt.member.id, organizationId));
        return;
      }
    } catch {
    }
    setError(true);
  }

  const acknowledgeButton = (
    <Button onClick={acknowledge} size="operational" type="button" variant="outline">
      Acknowledge receipt and open member record
    </Button>
  );
  const acknowledgeError = error ? (
    <p className="text-sm text-danger-foreground" role="alert">
      The receipt is confirmed, but the local retry could not be cleared. Try again.
    </p>
  ) : null;

  return (
    <>
      <section className="space-y-3 rounded-xl border border-border p-4" aria-label="Previous registration">
        {receipt ? (
          <>
            <p className="text-base font-semibold text-foreground break-words" role="status">
              Member registered: {formatRegisteredMemberLabel(receipt)}
            </p>
            <div className="flex flex-col gap-2 sm:flex-row sm:flex-wrap sm:items-center">
              <Button onClick={() => setReceiptOpen(true)} ref={viewReceiptRef} size="operational" type="button">
                View receipt
              </Button>
              {acknowledgeButton}
            </div>
          </>
        ) : (
          <>
            <p>Check whether the previous registration was recorded. Do not collect cash again while its status is unconfirmed.</p>
            <Button type="button" size="operational" disabled={pending} onClick={() => {
              startTransition(async () => {
                try {
                  setResult(await lookupRegistrationReceiptAction(organizationId, attemptKey,
                    Object.fromEntries(sites.map(site => [site.id, site.timezone]))));
                } catch {
                  setResult({ status: "unavailable" });
                }
              });
            }}>{pending ? "Checking…" : "Check previous registration"}</Button>
          </>
        )}
        {result?.status === "unconfirmed" ? <p role="status">No receipt is confirmed yet. The attempt remains protected. Check again before collecting cash.</p> : null}
        {result?.status === "unavailable" ? <p role="alert">The receipt could not be checked. Nothing was cleared. Try again.</p> : null}
        {acknowledgeError}
      </section>

      {receipt ? (
        <RegistrationReceiptDialog
          actions={acknowledgeButton}
          alerts={acknowledgeError}
          onOpenChange={setReceiptOpen}
          onReturnFocus={() => viewReceiptRef.current?.focus()}
          open={receiptOpen}
          receipt={receipt}
          timeZone={sites.find(site => site.id === receipt.site.id)?.timezone ?? MOROCCO_TIME_ZONE}
        />
      ) : null}
    </>
  );
}
