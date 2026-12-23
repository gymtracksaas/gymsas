"use client";

import Link from "next/link";
import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import type { FormEvent } from "react";

import { FORM_SUBMIT_CLASS, TEXT_LINK_CLASS } from "@/components/actions";
import { StatusMessage } from "@/components/status";
import { TextField } from "@/components/text-field";
import { Button } from "@/components/ui/button";
import {
  RECOVERY_CONFIRMATION_MESSAGE,
  RECOVERY_LIMIT_MESSAGE,
  postPasswordRecovery,
  recoveryRequestOutcome,
  rememberedRecoveryEmail,
  type RecoveryRequestOutcome,
} from "@/lib/auth/password-recovery";

const PROBLEMS: Record<Exclude<RecoveryRequestOutcome, "sent">, string> = {
  limited: RECOVERY_LIMIT_MESSAGE,
  invalid: "Enter a valid email address.",
  unavailable: "We could not send your request. Try again in a moment.",
};

function subscribeToHydration() {
  return () => undefined;
}

export default function ForgotPasswordForm() {
  const hydrated = useSyncExternalStore(subscribeToHydration, () => true, () => false);
  const [email, setEmail] = useState(rememberedRecoveryEmail);
  const [pending, setPending] = useState(false);
  const [outcome, setOutcome] = useState<RecoveryRequestOutcome | null>(null);
  const inFlight = useRef(false);
  const confirmation = useRef<HTMLDivElement>(null);
  const problem = outcome === null || outcome === "sent" ? null : PROBLEMS[outcome];
  const label = pending ? "Sending…" : "Send reset link";

  useEffect(() => {
    if (outcome === "sent") confirmation.current?.focus();
  }, [outcome]);

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (inFlight.current) return;
    inFlight.current = true;
    setPending(true);
    setOutcome(null);
    const reply = await postPasswordRecovery("/forgot-password/submit", { email });
    setOutcome(recoveryRequestOutcome(reply));
    setPending(false);
    inFlight.current = false;
  }

  if (outcome === "sent") {
    return (
      <div className="space-y-4 focus:outline-none" ref={confirmation} tabIndex={-1}>
        <StatusMessage label="Check your email" tone="positive">
          {RECOVERY_CONFIRMATION_MESSAGE}
        </StatusMessage>
        <Link className={`${TEXT_LINK_CLASS} w-full`} href="/login" prefetch={false}>
          Back to sign in
        </Link>
      </div>
    );
  }

  return (
    <form className="space-y-5" onSubmit={handleSubmit}>
      {problem ? (
        <StatusMessage id="recovery-error" label="Not sent" tone="critical">
          {problem}
        </StatusMessage>
      ) : null}
      <TextField
        autoComplete="email"
        describedBy={problem ? "recovery-error" : undefined}
        disabled={pending || !hydrated}
        id="email"
        inputMode="email"
        label="Email"
        name="email"
        onChange={setEmail}
        placeholder="you@example.com"
        required
        type="email"
        value={email}
      />
      <Button
        variant="unstyled"
        aria-busy={pending}
        className={FORM_SUBMIT_CLASS}
        disabled={pending || !hydrated}
        type="submit"
      >
        {label}
      </Button>
      <p aria-live="polite" className="sr-only" role="status">
        {pending ? label : ""}
      </p>
      <Link className={`${TEXT_LINK_CLASS} w-full`} href="/login" prefetch={false}>
        Back to sign in
      </Link>
    </form>
  );
}
