"use client";

import { operationalFieldClass } from "@/components/ui/field";
import { Button } from "@/components/ui/button";
import { NativeSelect } from "@/components/ui/select";
import { startTransition, useActionState, useEffect, useEffectEvent, useMemo, useRef, useState, useSyncExternalStore, useTransition, type FormEvent } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { DiscardChangesDialog, useSurroundingUnsavedChanges, useUnsavedChanges } from "@/components/unsaved-changes";

import { FORM_SUBMIT_CLASS } from "@/components/actions";
import { lookupRegistrationReceiptAction, registerAndCollectAction, type RegisterCollectFormState } from "../actions";
import { currentSessionRevision } from "@/lib/auth/session-revision";
import { markDashboardDataChanged } from "@/lib/view-data/route-freshness";
import { acknowledgeRegistrationAttempt, clearRejectedRegistrationAttempt, readRegistrationAttempt, saveRegistrationAttempt } from "../register-attempt";
import { memberDetailHref, memberListHref } from "../contracts";
import { authorizedChoice, cashCodeSetupResolved, registerPinRequired, replayableRegistration, retryBlocked } from "../register-contract";
import { cashCodeCopy } from "../../deadlines/cash-code-copy";
import { CodeButton } from "../../deadlines/checkout-triggers";
import { useCheckoutWorkspace } from "../../deadlines/checkout-workspace";
import { formatPrice, formatSiteDate, MOROCCO_TIME_ZONE } from "@/lib/format";
import { membershipWindow, siteToday } from "../../deadlines/receipt";
import type { ReceiptSummary } from "../../deadlines/receipt";
import { formatRegisteredMemberLabel, RegistrationReceiptDialog } from "./registration-receipt-dialog";

const LABEL = "block text-sm font-medium text-foreground";
const HINT = "mt-1 text-sm text-muted-foreground";

export type RegisterSite = { id: string; name: string; timezone: string };
export type RegisterPlan = { id: string; name: string; price: string; durationMonths: number };
export type RegisterAnotherStatus = "idle" | "loading" | "failed" | "denied";

const subscribeHydration = () => () => {};

export function RegisterCollectForm({
  attemptScope,
  organizationId,
  listHref,
  sites,
  plans,
  cashPinRequired,
  hasCashPin,
  anotherStatus,
  restarted,
  onReceipt,
  onRegisterAnother,
}: {
  attemptScope: string;
  organizationId: string;
  listHref: string;
  sites: RegisterSite[];
  plans: RegisterPlan[];
  cashPinRequired: boolean;
  hasCashPin: boolean;
  anotherStatus: RegisterAnotherStatus;
  restarted: boolean;
  onReceipt: (receipt: ReceiptSummary) => void;
  onRegisterAnother: () => void;
}) {
  const router = useRouter();
  const surrounding = useSurroundingUnsavedChanges();
  const own = useUnsavedChanges();
  const guard = surrounding ?? own;
  const { track, saved } = guard;
  const [freshKey] = useState(() => crypto.randomUUID());
  const [storageFault, setStorageFault] = useState(false);
  const [acknowledgementFailed, setAcknowledgementFailed] = useState(false);
  const inFlight = useRef(false);
  const submittedKey = useRef<string | null>(null);
  const viewReceiptRef = useRef<HTMLButtonElement>(null);
  const restartingRef = useRef(false);
  const hydrated = useSyncExternalStore(subscribeHydration, () => true, () => false);
  const recoveryKey = useMemo(() => {
    if (!hydrated) return undefined;
    try {
      return readRegistrationAttempt(window.sessionStorage, attemptScope);
    } catch {
      return undefined;
    }
  }, [hydrated, attemptScope]);
  const recovery = { ready: hydrated, key: recoveryKey };
  const attemptKey = recovery.key ?? freshKey;
  function clearConfirmedAttempt(key: string) {
    try {
      const storage = window.sessionStorage;
      if (readRegistrationAttempt(storage, attemptScope) === null ||
        acknowledgeRegistrationAttempt(storage, attemptScope, key)) return;
    } catch {
    }
    setAcknowledgementFailed(true);
  }
  const [state, formAction, pending] = useActionState<RegisterCollectFormState, FormData>(async (previous, data) => {
    const next = await registerAndCollectAction(previous, data);
    const dataKey = data.get("idempotencyKey");
    const key = typeof dataKey === "string" && dataKey ? dataKey : submittedKey.current ?? attemptKey;
    if (next.receipt) {
      clearConfirmedAttempt(key);
      markDashboardDataChanged({ sessionRevision: currentSessionRevision(), organizationId });
    }
    return next;
  }, { message: null });
  const [uncertainKey, setUncertainKey] = useState<string>();
  if (state.outcomeUnknown && uncertainKey !== attemptKey) setUncertainKey(attemptKey);
  const recovering = typeof recovery.key === "string" || uncertainKey === attemptKey || state.outcomeUnknown === true;
  const storageReady = recovery.ready && recovery.key !== undefined && !storageFault;

  useEffect(() => {
    inFlight.current = false;
    if (!state.message || state.receipt || state.outcomeUnknown) return;
    try {
      clearRejectedRegistrationAttempt(window.sessionStorage, attemptScope, submittedKey.current ?? attemptKey, {
        priorOutcomeUnknown: recovering,
      });
    } catch {
    }
  }, [state, attemptScope, attemptKey, recovering]);
  const [attempt, setAttempt] = useState<FormData | null>(null);
  const [retryPending, startRetry] = useTransition();
  const [lookupPending, startLookup] = useTransition();
  const [lookup, setLookup] = useState<{ key: string; result: Awaited<ReturnType<typeof lookupRegistrationReceiptAction>> }>();

  const [draft, setDraft] = useState(() => ({
    siteId: sites.length === 1 ? sites[0]?.id ?? "" : "",
    firstName: "",
    lastName: "",
    phone: "",
    email: "",
    planId: "",
    startDate: sites.length === 1 ? siteToday(sites[0]?.timezone ?? "") : "",
  }));
  const update = (key: keyof typeof draft) => (event: { target: { value: string } }) =>
    setDraft((current) => ({ ...current, [key]: event.target.value }));
  const updateSite = (event: { target: { value: string } }) => {
    const site = sites.find((item) => item.id === event.target.value);
    setDraft((current) => ({ ...current, siteId: event.target.value, startDate: siteToday(site?.timezone ?? "") }));
  };

  const siteId = authorizedChoice(draft.siteId, sites);
  const planId = authorizedChoice(draft.planId, plans);
  const plan = plans.find((item) => item.id === planId);
  const free = plan?.price === "0.00";
  const selectedSite = sites.find((item) => item.id === siteId);
  const preview = plan && draft.startDate ? membershipWindow(draft.startDate, plan.durationMonths) : null;
  const previewToday = siteToday(selectedSite?.timezone ?? MOROCCO_TIME_ZONE);
  const previewRenewalFrom = preview && preview.renewalFrom && previewToday && preview.renewalFrom >= previewToday ? preview.renewalFrom : "";
  const workspace = useCheckoutWorkspace();
  const codeSavedVersion = workspace?.codeSavedVersion ?? 0;
  const effectiveHasCashPin = workspace?.hasCashPin ?? hasCashPin;
  const [requiredStamp, setRequiredStamp] = useState<{ state: RegisterCollectFormState; version: number } | null>(null);
  if (state.recovery === "required" && requiredStamp?.state !== state) {
    setRequiredStamp({ state, version: codeSavedVersion });
  }
  const setupResolved = cashCodeSetupResolved({
    recovery: state.recovery,
    codeSavedVersion,
    requiredVersion: requiredStamp?.state === state ? requiredStamp.version : null,
  });
  const activeRecovery = setupResolved ? undefined : state.recovery;
  const [pinDemanded, setPinDemanded] = useState(false);
  if (!pinDemanded && (state.code === "CASH_CODE_REQUIRED" || state.code === "CASH_CODE_INVALID" || state.code === "CASH_CODE_LOCKED")) {
    setPinDemanded(true);
  }
  const pinRequired = registerPinRequired({ cashPinRequired: cashPinRequired || pinDemanded, recoveryCode: state.code, recovery: activeRecovery, planPrice: plan?.price ?? null });
  const setupNeeded = pinRequired && (!effectiveHasCashPin || activeRecovery === "required");
  const submittedAt = useRef<number | null>(null);
  useEffect(() => {
    if (state.receipt && submittedAt.current !== null) {
      const start = submittedAt.current;
      submittedAt.current = null;
      const name = "gymtrack.registration.receipt";
      try {
        performance.clearMeasures(name);
        performance.measure(name, { start });
      } catch {
        return;
      }
    }
  }, [state.receipt]);
  const pinRef = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (activeRecovery === "invalid" || setupResolved) pinRef.current?.focus();
  }, [activeRecovery, setupResolved]);
  const retryDisabled = retryBlocked({ pending, retryPending, attemptCaptured: attempt !== null });
  const lookupResult = lookup?.key === attemptKey ? lookup.result : undefined;
  const receipt = state.receipt ?? (lookupResult?.status === "found" ? lookupResult.receipt : undefined);
  const done = Boolean(receipt);
  const unresolved = !done && Boolean(state.outcomeUnknown);
  const memberId = receipt?.member.id;

  const [openedForReceipt, setOpenedForReceipt] = useState<ReceiptSummary | null>(null);
  const [receiptOpen, setReceiptOpen] = useState(false);
  if (receipt && openedForReceipt !== receipt) {
    setOpenedForReceipt(receipt);
    setReceiptOpen(true);
  }

  useEffect(() => {
    if (anotherStatus === "failed" || anotherStatus === "denied") restartingRef.current = false;
  }, [anotherStatus]);

  useEffect(() => {
    if (restarted) document.getElementById(sites.length === 1 ? "register-firstName" : "register-site")?.focus();
  }, [restarted, sites.length]);
  const reportReceipt = useEffectEvent(onReceipt);
  useEffect(() => {
    if (!receipt) return;
    saved();
    reportReceipt(receipt);
  }, [receipt, saved]);

  function acknowledgeReceipt(): boolean {
    try {
      const key = submittedKey.current ?? attemptKey;
      if (readRegistrationAttempt(window.sessionStorage, attemptScope) === null ||
        acknowledgeRegistrationAttempt(window.sessionStorage, attemptScope, key)) return true;
    } catch {
    }
    setAcknowledgementFailed(true);
    return false;
  }

  function handleRegisterAnother() {
    if (!acknowledgeReceipt()) return;
    restartingRef.current = true;
    onRegisterAnother();
  }

  function checkPreviousRegistration() {
    if (done || pending || retryPending || lookupPending || inFlight.current) return;
    inFlight.current = true;
    startLookup(async () => {
      try {
        const result = await lookupRegistrationReceiptAction(organizationId, attemptKey,
          Object.fromEntries(sites.map((site) => [site.id, site.timezone])));
        if (result.status === "found") {
          clearConfirmedAttempt(attemptKey);
          markDashboardDataChanged({ sessionRevision: currentSessionRevision(), organizationId });
        }
        setLookup({ key: attemptKey, result });
      } catch {
        setLookup({ key: attemptKey, result: { status: "unavailable" } });
      } finally {
        inFlight.current = false;
      }
    });
  }

  function claimAttempt(key = attemptKey) {
    if (!storageReady || inFlight.current) return false;
    inFlight.current = true;
    try {
      if (saveRegistrationAttempt(window.sessionStorage, attemptScope, key)) return true;
    } catch {
    }
    inFlight.current = false;
    setStorageFault(true);
    return false;
  }

  const submit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (pending || retryPending || lookupPending || unresolved || done || !claimAttempt(attemptKey)) return;
    const data = new FormData(event.currentTarget);
    data.set("idempotencyKey", attemptKey);
    submittedKey.current = attemptKey;
    if (pinRef.current) pinRef.current.value = "";
    submittedAt.current = performance.now();
    setAttempt(replayableRegistration(data));
    startTransition(() => formAction(data));
  };

  if (done && receipt) {
    const memberLabel = formatRegisteredMemberLabel(receipt);
    const timeZone = sites.find((site) => site.id === receipt.site.id)?.timezone ?? MOROCCO_TIME_ZONE;
    const registerAnotherButton = (
      <Button disabled={anotherStatus === "loading"} onClick={handleRegisterAnother} size="operational" type="button" variant="outline">
        {anotherStatus === "loading" ? "Preparing…" : "Register another member"}
      </Button>
    );
    const memberRecordLink = memberId ? (
      <Button asChild size="operational" variant="outline">
        <Link
          href={memberDetailHref(memberId, organizationId)}
          onClick={(event) => {
            if (event.button !== 0 || event.metaKey || event.ctrlKey || event.altKey || event.shiftKey) return;
            if (!acknowledgeReceipt()) event.preventDefault();
          }}
          prefetch={false}
        >
          Open the member record
        </Link>
      </Button>
    ) : null;
    const confirmationAlerts = (anotherStatus === "failed" || anotherStatus === "denied" || acknowledgementFailed) ? (
      <>
        {anotherStatus === "failed" ? <p className="text-sm text-danger-foreground" role="alert">The plan options could not be refreshed. Try again.</p> : null}
        {anotherStatus === "denied" ? <p className="text-sm text-danger-foreground" role="alert">Your access no longer allows registration. Reload the page.</p> : null}
        {acknowledgementFailed ? <p className="text-sm text-danger-foreground" role="alert">The receipt is confirmed, but the local retry could not be cleared. Try again.</p> : null}
      </>
    ) : null;

    return (
      <>
        <section aria-label="Registration confirmed" className="space-y-4">
          <p className="text-base font-semibold text-foreground break-words" role="status">
            Member registered: {memberLabel}
          </p>
          <div className="flex flex-col gap-2 sm:flex-row sm:flex-wrap sm:items-center">
            <Button onClick={() => setReceiptOpen(true)} ref={viewReceiptRef} size="operational" type="button">
              View receipt
            </Button>
            {registerAnotherButton}
            {memberRecordLink}
          </div>
          {confirmationAlerts ? <div className="space-y-2">{confirmationAlerts}</div> : null}
        </section>

        <RegistrationReceiptDialog
          actions={(
            <>
              {registerAnotherButton}
              {memberRecordLink}
            </>
          )}
          alerts={confirmationAlerts}
          onOpenChange={setReceiptOpen}
          onReturnFocus={() => {
            if (!restartingRef.current) viewReceiptRef.current?.focus();
          }}
          open={receiptOpen}
          receipt={receipt}
          timeZone={timeZone}
        />
      </>
    );
  }

  return (
    <>
    <form
      ref={track}
      method="post"
      onSubmit={submit}
      aria-busy={pending || retryPending || lookupPending}
      className="space-y-5"
    >
      <input name="organizationId" type="hidden" value={organizationId} />
      <input name="idempotencyKey" type="hidden" value={hydrated && recovery.ready ? attemptKey : ""} />
      {sites.map((site) => <input key={site.id} name={`siteTimeZone:${site.id}`} type="hidden" value={site.timezone} />)}
      {recovering ? (
        <p className="rounded-lg border border-warning-border bg-warning/50 px-4 py-3 text-sm text-warning-foreground" role="status">
          A previous registration still needs confirmation. Re-enter the same details and enter your cash code again to recover that attempt. Do not collect cash again.
        </p>
      ) : null}
      {storageFault || (recovery.ready && recovery.key === undefined) ? (
        <p className="rounded-lg border border-danger-border bg-danger/50 px-4 py-3 text-sm text-danger-foreground" role="alert">
          Registration is paused because this browser cannot protect your retry. Reload with session storage enabled. If a collection was already submitted, check the member record before collecting again.
        </p>
      ) : null}
      {unresolved ? (
        <p aria-live="polite" className="rounded-lg border border-warning-border bg-warning/50 px-4 py-3 text-sm text-warning-foreground" role="status">
          {state.message}
        </p>
      ) : null}
      {recovering ? (
        <div className="space-y-2">
          <Button disabled={pending || retryPending || lookupPending} onClick={checkPreviousRegistration} size="operational" type="button">
            {lookupPending ? "Checking…" : "Check previous registration"}
          </Button>
          {lookupResult?.status === "unconfirmed" ? <p role="status">No receipt is confirmed yet. Do not collect cash again while this attempt is unconfirmed.</p> : null}
          {lookupResult?.status === "unavailable" ? <p role="alert">The receipt could not be checked. Nothing was cleared. Try again.</p> : null}
        </div>
      ) : null}
      <fieldset className="space-y-5 disabled:opacity-70" disabled={pending || lookupPending || unresolved}>
        <div>
          <label className={LABEL} htmlFor="register-site">Site</label>
          <NativeSelect className={`mt-1.5 ${operationalFieldClass}`} id="register-site" name="siteId" onChange={updateSite} required value={siteId}>
            <option disabled value="">Choose an authorized site</option>
            {sites.map((site) => <option key={site.id} value={site.id}>{site.name}</option>)}
          </NativeSelect>
          {sites.length === 1 ? <p className={HINT}>Your only assigned site is selected.</p> : null}
        </div>
        <div>
          <label className={LABEL} htmlFor="register-firstName">First name</label>
          <input autoComplete="given-name" className={`mt-1.5 ${operationalFieldClass}`} id="register-firstName" maxLength={100} name="firstName" onChange={update("firstName")} required value={draft.firstName} />
        </div>
        <div>
          <label className={LABEL} htmlFor="register-lastName">Last name</label>
          <input autoComplete="family-name" className={`mt-1.5 ${operationalFieldClass}`} id="register-lastName" maxLength={100} name="lastName" onChange={update("lastName")} required value={draft.lastName} />
        </div>
        <div>
          <label className={LABEL} htmlFor="register-phone">Phone</label>
          <p className={HINT} id="register-phone-hint">Optional. Use 10 digits starting with 05, 06 or 07, or an international number starting with +. A Moroccan phone enables the WhatsApp receipt.</p>
          <input aria-describedby="register-phone-hint" autoComplete="tel" className={`mt-1.5 ${operationalFieldClass}`} id="register-phone" inputMode="tel" name="phone" onChange={update("phone")} type="tel" value={draft.phone} />
        </div>
        <div>
          <label className={LABEL} htmlFor="register-email">Email</label>
          <p className={HINT} id="register-email-hint">Optional. For example, name@example.com.</p>
          <input aria-describedby="register-email-hint" autoComplete="email" className={`mt-1.5 ${operationalFieldClass}`} id="register-email" maxLength={255} name="email" onChange={update("email")} type="email" value={draft.email} />
        </div>
        <div>
          <label className={LABEL} htmlFor="register-plan">Plan</label>
          <NativeSelect className={`mt-1.5 ${operationalFieldClass}`} id="register-plan" name="planId" onChange={update("planId")} required value={planId}>
            <option disabled value="">Choose a plan</option>
            {plans.map((item) => <option key={item.id} value={item.id}>{item.name} · {formatPrice(item.price)}</option>)}
          </NativeSelect>
        </div>
        <div>
          <label className={LABEL} htmlFor="register-startDate">Start date</label>
          <input className={`mt-1.5 ${operationalFieldClass}`} id="register-startDate" name="startDate" onChange={update("startDate")} required type="date" value={draft.startDate} />
        </div>
        {preview?.endDate ? (
          <div aria-live="polite" className="rounded-xl border border-border bg-background px-4 py-3 text-sm tabular-nums" data-testid="register-preview">
            <p>Membership ends: <strong>{formatSiteDate(preview.endDate)}</strong></p>
            {previewRenewalFrom ? <p>Renewal from: <strong>{formatSiteDate(previewRenewalFrom)}</strong></p> : null}
            <p>Amount: <strong>{plan ? formatPrice(plan.price) : ""}{free ? " (Free plan)" : ""}</strong></p>
          </div>
        ) : null}
        {pinRequired ? (
          <div>
            <label className={LABEL} htmlFor="register-pin">Cash code (4 digits)</label>
            <p className={HINT} id="register-pin-hint">
              {effectiveHasCashPin && activeRecovery !== "required"
                ? "Your personal cash code confirms this collection."
                : `Cash collection on paid plans needs your personal cash code. Choose “${cashCodeCopy.en.title}” before confirming.`}
            </p>
            {setupNeeded ? <CodeButton /> : null}
            <input aria-describedby="register-pin-hint" autoComplete="off" className={`mt-1.5 ${operationalFieldClass}`} id="register-pin" inputMode="numeric" maxLength={4} minLength={4} name="pin" pattern="[0-9]{4}" ref={pinRef} required type="password" />
          </div>
        ) : null}
        {state.message && !unresolved && !setupResolved ? (
          <p aria-live="polite" className="rounded-lg border border-danger-border bg-danger/50 px-4 py-3 text-sm text-danger-foreground" role="alert">{state.message}</p>
        ) : null}
        <Button variant="unstyled" className={FORM_SUBMIT_CLASS} disabled={!hydrated || !storageReady || pending || lookupPending || unresolved} type="submit">
          {pending ? "Saving…" : recovering ? "Recover previous registration" : free ? "Confirm Free Membership" : "Confirm Cash Received"}
        </Button>
      </fieldset>
      {unresolved && attempt ? (
        <div className="flex flex-wrap gap-3">
          <Button variant="unstyled" className={FORM_SUBMIT_CLASS} disabled={retryDisabled || lookupPending || !storageReady} onClick={() => {
            const dataKey = attempt.get("idempotencyKey");
            const retryKey = typeof dataKey === "string" && dataKey ? dataKey : submittedKey.current ?? attemptKey;
            if (retryDisabled || lookupPending || !claimAttempt(retryKey)) return;
            attempt.set("idempotencyKey", retryKey);
            submittedKey.current = retryKey;
            submittedAt.current = performance.now();
            startRetry(() => formAction(attempt));
          }} type="button">Retry the same collection</Button>
          <Link
            className="inline-flex min-h-11 items-center text-sm font-semibold text-primary underline"
            href={memberListHref(organizationId)}
            onNavigate={(event) => {
              if (guard.isChanged()) {
                event.preventDefault();
                guard.run(() => router.push(memberListHref(organizationId)));
              }
            }}
            prefetch={false}
          >
            Check the member list
          </Link>
        </div>
      ) : null}
      <div>
        <Link
          className="inline-flex min-h-11 items-center text-sm font-semibold text-primary transition-colors hover:text-success-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background focus-visible:outline-none"
          href={listHref}
          onNavigate={(event) => {
            if (guard.isChanged()) {
              event.preventDefault();
              guard.run(() => router.push(listHref));
            }
          }}
          prefetch={false}
        >
          Cancel
        </Link>
      </div>
    </form>
    {surrounding ? null : <DiscardChangesDialog guard={own} />}
    </>
  );
}
