"use client";

import { useState } from "react";

import { changePasswordAction, type PasswordChangeActionResult } from "./_actions/change-password";
import { createBrowserSupabaseClient } from "@/lib/supabase/client";

export function PasswordChangeForm() {
  const [state, setState] = useState<PasswordChangeActionResult | "idle">("idle");
  const [pending, setPending] = useState(false);

  async function submit(formData: FormData) {
    if (pending) return;
    setPending(true);
    setState("idle");
    const currentPassword = formData.get("currentPassword");
    const newPassword = formData.get("newPassword");
    const confirmation = formData.get("confirmPassword");
    if (
      typeof currentPassword !== "string" || !currentPassword ||
      typeof newPassword !== "string" || newPassword.length < 8 || newPassword.length > 72 ||
      newPassword !== confirmation
    ) {
      setState("rejected");
      setPending(false);
      return;
    }

    try {
      const supabase = createBrowserSupabaseClient();
      const { data, error: userError } = await supabase.auth.getUser();
      const email = data.user?.email;
      if (userError || !email) {
        setState("unavailable");
        setPending(false);
        return;
      }
      const { error: signInError } = await supabase.auth.signInWithPassword({
        email,
        password: currentPassword,
      });
      if (signInError) {
        setState("rejected");
        setPending(false);
        return;
      }

      const requestBody = new FormData();
      requestBody.set("newPassword", newPassword);
      const result = await changePasswordAction(requestBody);
      if (result === "changed") {
        try {
          await supabase.auth.signOut({ scope: "local" });
        } catch {
          // The server already confirmed global refresh-token revocation and
          // cleared the gate; a local cookie cleanup failure cannot undo that.
        }
        setState("changed");
      } else {
        setState(result);
      }
    } catch {
      setState("unavailable");
    } finally {
      setPending(false);
    }
  }

  return (
    <form action={submit} className="space-y-4">
      {state !== "idle" ? (
        <p aria-live="polite" className="rounded-lg border border-slate-700 bg-slate-900 p-3 text-sm text-slate-200" role="status">
          {state === "changed" ? "Password changed. Sign in again with your new password." : null}
          {state === "expired" ? "This temporary credential expired. Ask a Platform Admin to issue a new one." : null}
          {state === "rejected" ? "Check your current password and enter a matching new password of at least 8 characters." : null}
          {state === "unavailable" ? "We could not confirm the password change. The gate remains in place; try again or contact a Platform Admin." : null}
        </p>
      ) : null}
      {state === "changed" ? (
        <a className="inline-flex rounded-lg bg-emerald-700 px-4 py-2 font-semibold text-white" href="/login">Go to sign in</a>
      ) : (
        <>
          <label className="block space-y-2 text-sm font-medium text-slate-200">
            <span>Current temporary password</span>
            <input autoComplete="current-password" className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2" disabled={pending} name="currentPassword" required type="password" />
          </label>
          <label className="block space-y-2 text-sm font-medium text-slate-200">
            <span>New password</span>
            <input autoComplete="new-password" className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2" disabled={pending} maxLength={72} minLength={8} name="newPassword" required type="password" />
          </label>
          <label className="block space-y-2 text-sm font-medium text-slate-200">
            <span>Confirm new password</span>
            <input autoComplete="new-password" className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2" disabled={pending} maxLength={72} minLength={8} name="confirmPassword" required type="password" />
          </label>
          <button className="rounded-lg bg-emerald-700 px-4 py-2 font-semibold text-white disabled:opacity-60" disabled={pending} type="submit">
            {pending ? "Changing password…" : "Change password"}
          </button>
        </>
      )}
    </form>
  );
}
