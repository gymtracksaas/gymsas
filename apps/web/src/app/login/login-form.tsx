"use client";

import { useState } from "react";
import type { FormEvent } from "react";
import { useRouter } from "next/navigation";

import { FORM_SUBMIT_CLASS } from "@/components/actions";
import { StatusMessage } from "@/components/status";
import { TextField } from "@/components/text-field";
import { AUTH_ENTRY_PATH } from "@/lib/auth/auth-flow";
import { createBrowserSupabaseClient } from "@/lib/supabase/client";
import { errorMessageFor, fieldsFor, submitLabel } from "@/lib/ui/auth";

/**
 * Sign-in form.
 *
 * Authentication is performed by Supabase in the browser.
 *
 * On success, the user is sent to the canonical `/start` route.
 * `/start` is responsible for deciding which workspace the account can open.
 *
 * Important:
 * Do not call router.refresh() after router.replace().
 *
 * Navigating to `/start` already causes Next.js to request the new Server
 * Component tree. Calling refresh immediately afterwards would trigger another
 * server render and duplicate expensive authentication/context requests.
 */
export default function LoginForm() {
  const router = useRouter();

  const fields = fieldsFor("login");

  const [values, setValues] = useState<Record<string, string>>({
    email: "",
    password: "",
  });

  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState(false);

  async function handleSubmit(
    event: FormEvent<HTMLFormElement>,
  ) {
    event.preventDefault();

    if (pending) {
      return;
    }

    setError(null);
    setPending(true);

    try {
      const supabase = createBrowserSupabaseClient();

      const { error: signInError } =
        await supabase.auth.signInWithPassword({
          email: values.email,
          password: values.password,
        });

      if (signInError) {
        setError(errorMessageFor("login"));
        setPending(false);
        return;
      }

      /*
       * Replace instead of push:
       *
       * - navigation to `/start` already performs the required server render;
       * - no router.refresh() is needed;
       * - `/login` does not remain as an unnecessary history entry;
       * - prevents the duplicated `/start?_rsc=...` request previously seen
       *   during login.
       */
      router.replace(AUTH_ENTRY_PATH);
    } catch {
      setError(errorMessageFor("login"));
      setPending(false);
    }
  }

  return (
    <form
      className="space-y-5"
      onSubmit={handleSubmit}
    >
      {error ? (
        <StatusMessage
          id="login-error"
          label="Sign-in failed"
          tone="critical"
        >
          {error}
        </StatusMessage>
      ) : null}

      {fields.map((field) => (
        <TextField
          key={field.id}
          autoComplete={field.autoComplete}
          describedBy={
            error
              ? "login-error"
              : undefined
          }
          disabled={pending}
          hint={field.hint}
          id={field.id}
          inputMode={field.inputMode}
          label={field.label}
          minLength={field.minLength}
          name={field.name}
          onChange={(value) =>
            setValues((current) => ({
              ...current,
              [field.name]: value,
            }))
          }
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