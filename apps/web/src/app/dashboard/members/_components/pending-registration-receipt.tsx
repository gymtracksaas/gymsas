"use client";

import { useRef, useState, useSyncExternalStore, useTransition } from "react";
import { useRouter } from "next/navigation";

import { Button } from "@/components/ui/button";
import { MOROCCO_TIME_ZONE } from "@/lib/format";
import type { ReceiptSummary } from "../../deadlines/receipt";
import { lookupRegistrationReceiptAction } from "../actions";
import { memberDetailHref } from "../contracts";
import { REGISTRATION_INACCESSIBLE_MESSAGE } from "../register-contract";
import { acknowledgeRegistrationAttempt, readRegistrationAttempt } from "../register-attempt";
import { useDialogDismiss } from "../../_components/dashboard-form-dialog";
import { RegistrationReceipt, formatRegisteredMemberLabel, RegistrationReceiptDialog } from "./registration-receipt-dialog";

const subscribeHydration = () => () => {};

export function PendingRegistrationReceipt({ attemptScope, organizationId, sites }: {
  attemptScope: string;
  organizationId: string;
  sites: Array<{ id: string; timezone: string }>;
}) {
  const dismiss = useDialogDismiss();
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
        const href = memberDetailHref(receipt.member.id, organizationId);
        if (dismiss) router.replace(href, { scroll: false });
        else window.location.assign(href);
        return;
      }
    } catch {
    }
    setError(true);
  }

  const acknowledgeButton = (
    <Button onClick={acknowledge} size="operational" type="button" variant="outline">
      Voir le membre
    </Button>
  );
  const acknowledgeError = error ? (
    <p className="text-sm text-danger-foreground" role="alert">
      Le reçu est confirmé, mais la reprise enregistrée sur cet appareil n’a pas pu être effacée. Réessayez.
    </p>
  ) : null;

  if (receipt && dismiss) {
    return <RegistrationReceipt
      receipt={receipt}
      timeZone={sites.find(site => site.id === receipt.site.id)?.timezone ?? MOROCCO_TIME_ZONE}
      actions={<><Button onClick={dismiss} size="operational" type="button">Fermer</Button>{acknowledgeButton}</>}
      alerts={acknowledgeError}
    />;
  }

  return (
    <>
      <section className="space-y-3 rounded-xl border border-border p-4" aria-label="Inscription précédente">
        {receipt ? (
          <>
            <p className="text-base font-semibold text-foreground break-words" role="status">
              Membre inscrit : {formatRegisteredMemberLabel(receipt)}
            </p>
            <div className="flex flex-col gap-2 sm:flex-row sm:flex-wrap sm:items-center">
              <Button onClick={() => setReceiptOpen(true)} ref={viewReceiptRef} size="operational" type="button">
                Voir le reçu
              </Button>
              {acknowledgeButton}
            </div>
          </>
        ) : (
          <>
            <p>Vérifiez si l’inscription précédente a été enregistrée. N’encaissez pas de nouveau tant que son état n’est pas confirmé.</p>
            <Button type="button" size="operational" disabled={pending} onClick={() => {
              startTransition(async () => {
                try {
                  setResult(await lookupRegistrationReceiptAction(organizationId, attemptKey,
                    Object.fromEntries(sites.map(site => [site.id, site.timezone]))));
                } catch {
                  setResult({ status: "unavailable" });
                }
              });
            }}>{pending ? "Vérification…" : "Vérifier l’inscription"}</Button>
          </>
        )}
        {result?.status === "unconfirmed" ? <p role="status">Aucun reçu n’est encore confirmé. La tentative reste protégée. Vérifiez de nouveau avant d’encaisser.</p> : null}
        {result?.status === "inaccessible" ? <p role="alert">{REGISTRATION_INACCESSIBLE_MESSAGE}</p> : null}
        {result?.status === "unavailable" ? <p role="alert">Le reçu n’a pas pu être vérifié. Rien n’a été effacé. Réessayez.</p> : null}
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
