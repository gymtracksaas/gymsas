"use client";

import { useState, useSyncExternalStore, useTransition } from "react";
import { useRouter } from "next/navigation";

import { Button } from "@/components/ui/button";
import { ReceiptSummaryCard } from "../../deadlines/receipt-summary";
import { lookupRegistrationReceiptAction } from "../actions";
import { memberDetailHref } from "../contracts";
import { acknowledgeRegistrationAttempt, readRegistrationAttempt } from "../register-attempt";

const subscribeHydration = () => () => {};

export function PendingRegistrationReceipt({ attemptScope, organizationId, sites }: {
  attemptScope: string;
  organizationId: string;
  sites: Array<{ id: string; timezone: string }>;
}) {
  const router = useRouter();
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
  const [error, setError] = useState(false);
  const [pending, startTransition] = useTransition();

  if (!key) return null;
  const attemptKey = key;
  const receipt = result?.status === "found" ? result.receipt : null;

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

  return (
    <section className="space-y-3 rounded-xl border border-border p-4" aria-label="Previous registration">
      {receipt ? (
        <>
          <ReceiptSummaryCard locale="en" operation="registration" receipt={receipt} timeZone={sites.find(site => site.id === receipt.site.id)?.timezone ?? "Africa/Casablanca"} />
          <Button type="button" onClick={acknowledge}>Acknowledge receipt and open member record</Button>
        </>
      ) : (
        <>
          <p>Check whether the previous registration was recorded. Do not collect cash again while its status is unconfirmed.</p>
          <Button type="button" disabled={pending} onClick={() => {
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
      {error ? <p role="alert">The receipt is confirmed, but the local retry could not be cleared. Try again.</p> : null}
    </section>
  );
}
