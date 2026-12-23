"use client";

import { useEffect, useRef, useState } from "react";
import type { FormEvent } from "react";

import { ActionLink, ActionRow, FORM_SUBMIT_CLASS } from "@/components/actions";
import { StatusMessage } from "@/components/status";
import { TextField } from "@/components/text-field";
import { Button } from "@/components/ui/button";
import {
  PASSWORD_RULE_HINT,
  RECOVERY_LIMIT_MESSAGE,
  RECOVERY_SECRET_PATTERN,
  newPasswordProblem,
  postPasswordRecovery,
  recoveryCompletionOutcome,
  type RecoveryCompletionOutcome,
} from "@/lib/auth/password-recovery";
import type { StatusTone } from "@/lib/ui/presentation";

type RetryOutcome = "rejected_password" | "limited" | "unavailable";
type FinalOutcome = Exclude<RecoveryCompletionOutcome, RetryOutcome>;
type Stage = "reading" | "form" | FinalOutcome;

const RETRY_PROBLEMS: Record<RetryOutcome, string> = {
  rejected_password: "Use 8 to 72 characters.",
  limited: RECOVERY_LIMIT_MESSAGE,
  unavailable:
    "Password recovery is unavailable. Try again. If the link no longer works, request a new one.",
};

const RESULTS: Record<
  FinalOutcome,
  { label: string; tone: StatusTone; message: string; signIn: boolean; newLink: boolean }
> = {
  changed: {
    label: "Done",
    tone: "positive",
    message: "Password changed. Sign in with your new password.",
    signIn: true,
    newLink: false,
  },
  invalid_link: {
    label: "Link",
    tone: "caution",
    message: "This link is no longer valid.",
    signIn: false,
    newLink: true,
  },
  same_password: {
    label: "Not changed",
    tone: "caution",
    message:
      "Choose a password that differs from your current one. This link has been used.",
    signIn: false,
    newLink: true,
  },
  not_changed: {
    label: "Not changed",
    tone: "critical",
    message: "Your password was not changed. This link has been used.",
    signIn: false,
    newLink: true,
  },
  unknown: {
    label: "Not confirmed",
    tone: "critical",
    message:
      "We could not confirm that your password changed. Try signing in with the new password. If that fails, request a new link.",
    signIn: true,
    newLink: true,
  },
};

function isRetryOutcome(outcome: RecoveryCompletionOutcome): outcome is RetryOutcome {
  return outcome in RETRY_PROBLEMS;
}

export default function ResetPasswordForm() {
  const [stage, setStage] = useState<Stage>("reading");
  const [password, setPassword] = useState("");
  const [confirmation, setConfirmation] = useState("");
  const [problem, setProblem] = useState<string | null>(null);
  const [pending, setPending] = useState(false);
  const secret = useRef<string | null>(null);
  const inFlight = useRef(false);
  const result = useRef<HTMLDivElement>(null);
  const label = pending ? "Changing password…" : "Change password";

  useEffect(() => {
    let active = true;
    const capture = () => {
      const fragment = window.location.hash.slice(1);
      const path = window.location.pathname;
      if (fragment) {
        secret.current = fragment;
        window.history.replaceState(window.history.state, "", path);
      }
      const usable = RECOVERY_SECRET_PATTERN.test(secret.current ?? "");
      void Promise.resolve().then(() => {
        if (fragment) window.history.replaceState(null, "", path);
        if (!active) return;
        setProblem(null);
        setStage(usable ? "form" : "invalid_link");
      });
    };
    capture();
    window.addEventListener("hashchange", capture);
    return () => {
      active = false;
      window.removeEventListener("hashchange", capture);
    };
  }, []);

  useEffect(() => {
    if (stage !== "reading" && stage !== "form") result.current?.focus();
  }, [stage]);

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (inFlight.current || secret.current === null) return;
    const found = newPasswordProblem(password, confirmation);
    setProblem(found);
    if (found) return;
    inFlight.current = true;
    setPending(true);
    const outcome = recoveryCompletionOutcome(
      await postPasswordRecovery("/reset-password/submit", {
        secret: secret.current,
        newPassword: password,
      }),
    );
    inFlight.current = false;
    setPending(false);
    if (isRetryOutcome(outcome)) {
      setProblem(RETRY_PROBLEMS[outcome]);
      return;
    }
    secret.current = null;
    setPassword("");
    setConfirmation("");
    setStage(outcome);
  }

  if (stage === "reading") {
    return <p className="text-sm text-muted-foreground" role="status">Opening your link…</p>;
  }

  if (stage !== "form") {
    const view = RESULTS[stage];
    return (
      <div className="focus:outline-none" ref={result} tabIndex={-1}>
        <StatusMessage label={view.label} tone={view.tone}>
          {view.message}
        </StatusMessage>
        {stage === "changed" ? (
          <p className="mt-3 text-sm leading-relaxed text-muted-foreground">
            If the first sign-in is refused, try once more.
          </p>
        ) : null}
        <ActionRow>
          {view.signIn ? (
            <ActionLink emphasis="primary" href="/login?reauth=1">
              Go to sign in
            </ActionLink>
          ) : null}
          {view.newLink ? (
            <ActionLink emphasis={view.signIn ? "secondary" : "primary"} href="/forgot-password">
              Request a new link
            </ActionLink>
          ) : null}
        </ActionRow>
      </div>
    );
  }

  const describedBy = problem ? "reset-error" : undefined;
  return (
    <form className="space-y-5" onSubmit={handleSubmit}>
      {problem ? (
        <StatusMessage id="reset-error" label="Not changed" tone="critical">
          {problem}
        </StatusMessage>
      ) : null}
      <TextField
        autoComplete="new-password"
        describedBy={describedBy}
        disabled={pending}
        hint={PASSWORD_RULE_HINT}
        id="new-password"
        label="New password"
        minLength={8}
        name="new-password"
        onChange={setPassword}
        placeholder="New password"
        required
        type="password"
        value={password}
      />
      <TextField
        autoComplete="new-password"
        describedBy={describedBy}
        disabled={pending}
        id="confirm-password"
        label="Confirm new password"
        minLength={8}
        name="confirm-password"
        onChange={setConfirmation}
        placeholder="Repeat the new password"
        required
        type="password"
        value={confirmation}
      />
      <Button
        variant="unstyled"
        aria-busy={pending}
        className={FORM_SUBMIT_CLASS}
        disabled={pending}
        type="submit"
      >
        {label}
      </Button>
      <p aria-live="polite" className="sr-only" role="status">
        {pending ? label : ""}
      </p>
    </form>
  );
}
