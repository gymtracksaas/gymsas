"use client";

import { Button } from "@/components/ui/button";
import { useState } from "react";

import { changePasswordAction, resumePasswordChangeAction } from "./_actions/change-password";
import type { PasswordChangeActionResult } from "@/lib/api/credential-onboarding";
import { createBrowserSupabaseClient } from "@/lib/supabase/client";

export function PasswordChangeForm({ mode = "change" }: { mode?: "change" | "resume" }) {
  const [state, setState] = useState<PasswordChangeActionResult | null>(null);
  const [pending, setPending] = useState(false);

  async function submit(formData: FormData) {
    if (pending) return;
    setPending(true);
    setState(null);
    const currentPassword = formData.get("currentPassword");
    const newPassword = formData.get("newPassword");
    const confirmation = formData.get("confirmPassword");
    if (mode === "change" && (
      typeof currentPassword !== "string" || !currentPassword ||
      typeof newPassword !== "string" || newPassword.length < 8 || newPassword.length > 72 ||
      newPassword !== confirmation
    )) {
      setState({ kind: "rejected", code: null, status: null });
      setPending(false);
      return;
    }

    try {
      const supabase = createBrowserSupabaseClient();
      let result: PasswordChangeActionResult;
      if (mode === "resume") {
        result = await resumePasswordChangeAction();
      } else {
        const { data, error: userError } = await supabase.auth.getUser();
        const email = data.user?.email;
        if (userError || !email) {
          setState({ kind: "sign_in", code: null, status: null });
          return;
        }
        const { error: signInError } = await supabase.auth.signInWithPassword({
          email, password: currentPassword as string,
        });
        if (signInError) {
          setState({ kind: "rejected", code: null, status: null });
          return;
        }
        const requestBody = new FormData();
        requestBody.set("newPassword", newPassword as string);
        result = await changePasswordAction(requestBody);
      }
      if (result.kind === "changed") {
        try {
          await supabase.auth.signOut({ scope: "local" });
        } catch {
          // The server already confirmed global refresh-token revocation and
          // cleared the gate; a local cookie cleanup failure cannot undo that.
        }
        setState({ kind: "changed" });
      } else {
        setState(result);
      }
    } catch {
      setState({ kind: "unavailable", code: null, status: null });
    } finally {
      setPending(false);
    }
  }

  return (
    <form action={submit} className="space-y-4">
      {state !== null ? (
        <p aria-live="polite" className="rounded-lg border border-border bg-card p-3 text-sm text-foreground" role="status">
          {state?.kind === "changed" ? "Password changed. Sign in again with your new password." : null}
          {state?.kind === "expired" ? "This temporary credential expired. Ask a Platform Admin to issue a new one." : null}
          {state?.kind === "rejected" ? "Check your current password and enter a matching new password of at least 8 characters." : null}
          {state?.kind === "reconciliation_required" ? "An earlier password update needs confirmation. Refresh the credential status to confirm that update without changing the password again. If it remains unconfirmed, contact a Platform Admin." : null}
          {state?.kind === "blocked" ? "This credential operation cannot continue. Refresh its status or contact a Platform Admin." : null}
          {state?.kind === "sign_in" ? "Sign in again with your current credential to continue." : null}
          {state && state.kind !== "changed" && (state.code || state.status) ? <span className="mt-2 block">Reference: {state.code ?? "REQUEST_FAILED"}{state.status ? ` (HTTP ${state.status})` : ""}</span> : null}
          {state?.kind === "unavailable" ? "We could not confirm the password change. Refresh the credential status or contact a Platform Admin before submitting another password." : null}
        </p>
      ) : null}
      {state?.kind === "changed" ? (
        <a className="inline-flex rounded-lg bg-primary px-4 py-2 font-semibold text-primary-foreground" href="/login">Go to sign in</a>
      ) : state && state.kind !== "rejected" ? (
        <a className="inline-flex rounded-lg border border-border px-4 py-2 font-semibold text-foreground" href={state.kind === "sign_in" ? "/login" : "/start"}>
          {state.kind === "sign_in" ? "Go to sign in" : "Refresh credential status"}
        </a>
      ) : mode === "resume" ? (
        <Button variant="unstyled" className="rounded-lg bg-primary px-4 py-2 font-semibold text-primary-foreground disabled:opacity-60" disabled={pending} type="submit">
          {pending ? "Confirming password change…" : "Confirm existing password change"}
        </Button>
      ) : (
        <>
          <label className="block space-y-2 text-sm font-medium text-foreground">
            <span>Current temporary password</span>
            <input autoComplete="current-password" className="w-full rounded-lg border border-border bg-background px-3 py-2" disabled={pending} name="currentPassword" required type="password" />
          </label>
          <label className="block space-y-2 text-sm font-medium text-foreground">
            <span>New password</span>
            <input autoComplete="new-password" className="w-full rounded-lg border border-border bg-background px-3 py-2" disabled={pending} maxLength={72} minLength={8} name="newPassword" required type="password" />
          </label>
          <label className="block space-y-2 text-sm font-medium text-foreground">
            <span>Confirm new password</span>
            <input autoComplete="new-password" className="w-full rounded-lg border border-border bg-background px-3 py-2" disabled={pending} maxLength={72} minLength={8} name="confirmPassword" required type="password" />
          </label>
          <Button variant="unstyled" className="rounded-lg bg-primary px-4 py-2 font-semibold text-primary-foreground disabled:opacity-60" disabled={pending} type="submit">
            {pending ? "Changing password…" : "Change password"}
          </Button>
        </>
      )}
    </form>
  );
}
