"use client";

import { Button } from "@/components/ui/button";
import { useRef, useState } from "react";
import type { FormEvent } from "react";

import { changePasswordAction, resumePasswordChangeAction } from "./_actions/change-password";
import type { PasswordChangeActionResult } from "@/lib/api/credential-onboarding";
import {
  completeBrowserSignIn,
  rotateBrowserSessionRevision,
  signInAfterPasswordChange,
} from "@/lib/auth/post-sign-in";
import { createBrowserSupabaseClient } from "@/lib/supabase/client";

export function PasswordChangeForm({
  mode = "change",
  intro,
}: {
  mode?: "change" | "resume";
  intro?: string;
}) {
  const [state, setState] = useState<PasswordChangeActionResult | null>(null);
  const [phase, setPhase] = useState<"idle" | "submitting" | "opening-workspace">("idle");
  const submittingRef = useRef(false);
  const pending = phase !== "idle";

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (submittingRef.current || pending) return;
    submittingRef.current = true;
    setPhase("submitting");
    setState(null);

    const form = event.currentTarget;
    const formData = new FormData(form);
    const currentPassword = formData.get("currentPassword");
    const rawNewPassword = formData.get("newPassword");
    const confirmation = formData.get("confirmPassword");

    if (
      mode === "change" &&
      (typeof currentPassword !== "string" ||
        !currentPassword ||
        typeof rawNewPassword !== "string" ||
        rawNewPassword.length < 8 ||
        rawNewPassword.length > 72 ||
        rawNewPassword !== confirmation)
    ) {
      setState({ kind: "rejected", code: null, status: null });
      setPhase("idle");
      submittingRef.current = false;
      return;
    }

    const supabase = createBrowserSupabaseClient();
    let email: string | null = null;
    let nextPassword = typeof rawNewPassword === "string" ? rawNewPassword : "";
    let result: PasswordChangeActionResult;

    try {
      if (mode === "resume") {
        result = await resumePasswordChangeAction();
      } else {
        const { data, error: userError } = await supabase.auth.getUser();
        email = data.user?.email ?? null;
        if (userError || !email) {
          nextPassword = "";
          setState({ kind: "sign_in", code: null, status: null });
          setPhase("idle");
          submittingRef.current = false;
          return;
        }
        const { error: signInError } = await supabase.auth.signInWithPassword({
          email,
          password: currentPassword as string,
        });
        if (signInError) {
          nextPassword = "";
          setState({ kind: "rejected", code: null, status: null });
          setPhase("idle");
          submittingRef.current = false;
          return;
        }
        const requestBody = new FormData();
        requestBody.set("newPassword", nextPassword);
        result = await changePasswordAction(requestBody);
      }
    } catch {
      nextPassword = "";
      setState({ kind: "unavailable", code: null, status: null });
      setPhase("idle");
      submittingRef.current = false;
      return;
    }

    if (result.kind !== "changed") {
      nextPassword = "";
      setState(result);
      setPhase("idle");
      submittingRef.current = false;
      return;
    }

    form.reset();

    try {
      try {
        await supabase.auth.signOut({ scope: "local" });
      } catch {
      }

      if (mode === "change" && email && nextPassword && result.sessionValidAfter !== undefined) {
        setPhase("opening-workspace");
        const outcome = await signInAfterPasswordChange({
          email,
          password: nextPassword,
          sessionValidAfter: result.sessionValidAfter,
          auth: {
            signInWithPassword: (credentials) => supabase.auth.signInWithPassword(credentials),
            signOutLocal: () => supabase.auth.signOut({ scope: "local" }),
          },
        });
        nextPassword = "";
        if (outcome.kind === "signed_in") {
          completeBrowserSignIn();
          return;
        }
      }

      nextPassword = "";
      rotateBrowserSessionRevision();
      setState({ kind: "changed" });
      setPhase("idle");
      submittingRef.current = false;
    } catch {
      nextPassword = "";
      rotateBrowserSessionRevision();
      setState({ kind: "changed" });
      setPhase("idle");
      submittingRef.current = false;
    }
  }

  const hideIntro = phase === "opening-workspace" || state?.kind === "changed";

  return (
    <div>
      {!hideIntro && intro ? (
        <p className="mb-6 text-[15px] leading-relaxed text-muted-foreground">{intro}</p>
      ) : null}
      <form className="space-y-4" onSubmit={handleSubmit}>
        {phase === "opening-workspace" ? (
          <p
            aria-busy="true"
            aria-live="polite"
            className="rounded-lg border border-border bg-card p-3 text-sm text-foreground"
            role="status"
          >
            Password changed. Opening your workspace…
          </p>
        ) : state !== null ? (
          <p
            aria-live="polite"
            className="rounded-lg border border-border bg-card p-3 text-sm text-foreground"
            role="status"
          >
            {state.kind === "changed" ? "Password changed. Sign in with your new password." : null}
            {state.kind === "expired"
              ? "This temporary credential expired. Ask a Platform Admin to issue a new one."
              : null}
            {state.kind === "rejected"
              ? "Check your current password and enter a matching new password of at least 8 characters."
              : null}
            {state.kind === "reconciliation_required"
              ? "An earlier password update needs confirmation. Refresh the credential status to confirm that update without changing the password again. If it remains unconfirmed, contact a Platform Admin."
              : null}
            {state.kind === "blocked"
              ? "This credential operation cannot continue. Refresh its status or contact a Platform Admin."
              : null}
            {state.kind === "sign_in" ? "Sign in again with your current credential to continue." : null}
            {state.kind !== "changed" && (state.code || state.status) ? (
              <span className="mt-2 block">
                Reference: {state.code ?? "REQUEST_FAILED"}
                {state.status ? ` (HTTP ${state.status})` : ""}
              </span>
            ) : null}
            {state.kind === "unavailable"
              ? "We could not confirm the password change. Refresh the credential status or contact a Platform Admin before submitting another password."
              : null}
          </p>
        ) : null}
        {phase === "opening-workspace" ? null : state?.kind === "changed" ? (
          <a
            className="inline-flex rounded-lg bg-primary px-4 py-2 font-semibold text-primary-foreground"
            href="/login"
          >
            Go to sign in
          </a>
        ) : state && state.kind !== "rejected" ? (
          <a
            className="inline-flex rounded-lg border border-border px-4 py-2 font-semibold text-foreground"
            href={state.kind === "sign_in" ? "/login" : "/start"}
          >
            {state.kind === "sign_in" ? "Go to sign in" : "Refresh credential status"}
          </a>
        ) : mode === "resume" ? (
          <Button
            className="rounded-lg bg-primary px-4 py-2 font-semibold text-primary-foreground disabled:opacity-60"
            disabled={pending}
            type="submit"
            variant="unstyled"
          >
            {pending ? "Confirming password change…" : "Confirm existing password change"}
          </Button>
        ) : (
          <>
            <label className="block space-y-2 text-sm font-medium text-foreground">
              <span>Current temporary password</span>
              <input
                autoComplete="current-password"
                className="w-full rounded-lg border border-border bg-background px-3 py-2"
                disabled={pending}
                name="currentPassword"
                required
                type="password"
              />
            </label>
            <label className="block space-y-2 text-sm font-medium text-foreground">
              <span>New password</span>
              <input
                autoComplete="new-password"
                className="w-full rounded-lg border border-border bg-background px-3 py-2"
                disabled={pending}
                maxLength={72}
                minLength={8}
                name="newPassword"
                required
                type="password"
              />
            </label>
            <label className="block space-y-2 text-sm font-medium text-foreground">
              <span>Confirm new password</span>
              <input
                autoComplete="new-password"
                className="w-full rounded-lg border border-border bg-background px-3 py-2"
                disabled={pending}
                maxLength={72}
                minLength={8}
                name="confirmPassword"
                required
                type="password"
              />
            </label>
            <Button
              className="rounded-lg bg-primary px-4 py-2 font-semibold text-primary-foreground disabled:opacity-60"
              disabled={pending}
              type="submit"
              variant="unstyled"
            >
              {pending ? "Changing password…" : "Change password"}
            </Button>
          </>
        )}
      </form>
    </div>
  );
}
