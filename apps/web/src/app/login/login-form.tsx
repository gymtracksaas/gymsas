"use client";

import { useState } from "react";
import type { FormEvent } from "react";
import { useRouter } from "next/navigation";

import { FORM_SUBMIT_CLASS } from "@/components/actions";
import { StatusMessage } from "@/components/status";
import { TextField } from "@/components/text-field";
import { createBrowserSupabaseClient } from "@/lib/supabase/client";
import { AUTH_ENTRY_PATH } from "@/lib/auth/auth-flow";
import { errorMessageFor, fieldsFor, submitLabel } from "@/lib/ui/auth";

/**
 * Sign-in form.
 *
 * The authentication behaviour is unchanged and is not this component's to
 * decide: `signInWithPassword` on the publishable browser client, one fixed
 * error string for every failure, and — on success — convergence on `/start`,
 * which owns the choice of destination.
 *
 * What changed is presentation: field metadata (labels, hints, autocomplete) and
 * every string come from `@/lib/ui/auth`, the error is announced from the top of
 * the form, and a submit in flight is announced rather than only disabling the
 * button.
 */
export default function LoginForm() {
  const router = useRouter();
  const fields = fieldsFor("login");
  const [values, setValues] = useState<Record<string, string>>({ email: "", password: "" });
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState(false);

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError(null);
    setPending(true);
    try {
      const supabase = createBrowserSupabaseClient();
      const { error: signInError } = await supabase.auth.signInWithPassword({
        email: values.email,
        password: values.password,
      });
      if (signInError) {
        // Intentionally generic: never surface provider details.
        setError(errorMessageFor("login"));
        return;
      }
      // Converge on the canonical decision route rather than picking a
      // destination here: `/start` checks for a pending invitation first, and
      // duplicating that check inside login would let the two drift apart.
      router.push(AUTH_ENTRY_PATH);
      router.refresh();
    } catch {
      setError(errorMessageFor("login"));
    } finally {
      setPending(false);
    }
  }

  return (
    <form className="space-y-5" onSubmit={handleSubmit}>
      {error ? (
        <StatusMessage id="login-error" label="Sign-in failed" tone="critical">
          {error}
        </StatusMessage>
      ) : null}
      {fields.map((field) => (
        <TextField
          key={field.id}
          autoComplete={field.autoComplete}
          describedBy={error ? "login-error" : undefined}
          disabled={pending}
          hint={field.hint}
          id={field.id}
          inputMode={field.inputMode}
          label={field.label}
          minLength={field.minLength}
          name={field.name}
          onChange={(value) => setValues((current) => ({ ...current, [field.name]: value }))}
          placeholder={field.placeholder}
          required={field.required}
          type={field.type}
          value={values[field.name] ?? ""}
        />
      ))}
      <button
        aria-busy={pending}
        className={FORM_SUBMIT_CLASS}
        disabled={pending}
        type="submit"
      >
        {submitLabel("login", pending)}
      </button>
      <p aria-live="polite" className="sr-only" role="status">
        {pending ? submitLabel("login", true) : ""}
      </p>
    </form>
  );
}