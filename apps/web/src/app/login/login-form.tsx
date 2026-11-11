"use client";

import { useState } from "react";
import type { FormEvent } from "react";
import { useRouter } from "next/navigation";
import { ArrowRight } from "lucide-react";

import { FORM_SUBMIT_CLASS } from "@/components/actions";
import { StatusMessage } from "@/components/status";
import { TextField } from "@/components/text-field";
import { createBrowserSupabaseClient } from "@/lib/supabase/client";
import { AUTH_ENTRY_PATH } from "@/lib/auth/auth-flow";
import { errorMessageFor, fieldsFor, submitLabel } from "@/lib/ui/auth";

/**
 * Sign-in form.
 *
 * The authentication behaviour stays intentionally small:
 * authenticate with Supabase, then converge on `/start`, which owns the
 * post-login workspace decision.
 *
 * Navigation itself already causes `/start` to render with the new session,
 * so an additional router.refresh() would duplicate that server work.
 */
export default function LoginForm() {
  const router = useRouter();
  const fields = fieldsFor("login");
  const [values, setValues] = useState<Record<string, string>>({ email: "", password: "" });
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState(false);

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (pending) return;
    setError(null);
    setPending(true);
    try {
      const supabase = createBrowserSupabaseClient();
      const { error: signInError } = await supabase.auth.signInWithPassword({
        email: values.email,
        password: values.password,
      });
      if (signInError) {
        setError(errorMessageFor("login"));
        setPending(false);
        return;
      }
      router.replace(AUTH_ENTRY_PATH);
    } catch {
      setError(errorMessageFor("login"));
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
        <ArrowRight aria-hidden="true" className="ml-2 size-4 shrink-0" />
      </button>
      <p aria-live="polite" className="sr-only" role="status">
        {pending ? submitLabel("login", true) : ""}
      </p>
    </form>
  );
}
