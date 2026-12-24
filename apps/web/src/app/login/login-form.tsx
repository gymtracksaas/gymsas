"use client";

import { Button } from "@/components/ui/button";
import { useState, useSyncExternalStore } from "react";
import type { FormEvent } from "react";
import { flushSync } from "react-dom";
import { ArrowRight } from "lucide-react";
import Link from "next/link";

import { FORM_SUBMIT_CLASS, TEXT_LINK_CLASS } from "@/components/actions";
import { StatusMessage } from "@/components/status";
import { TextField } from "@/components/text-field";
import { createBrowserSupabaseClient } from "@/lib/supabase/client";
import { completeBrowserSignIn } from "@/lib/auth/post-sign-in";
import { errorMessageFor, fieldsFor, submitLabel } from "@/lib/ui/auth";
import { rememberRecoveryEmail } from "@/lib/auth/password-recovery";

function subscribeToHydration() {
  return () => undefined;
}

export default function LoginForm() {
  const hydrated = useSyncExternalStore(subscribeToHydration, () => true, () => false);
  const fields = fieldsFor("login");
  const [values, setValues] = useState<Record<string, string>>({ email: "", password: "" });
  const [error, setError] = useState<string | null>(null);
  const [stage, setStage] = useState<"idle" | "signing-in" | "opening-workspace">("idle");
  const pending = stage !== "idle";
  const label = stage === "opening-workspace" ? "Ouverture de votre espace…" : submitLabel("login", pending);

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (pending) return;
    setError(null);
    setStage("signing-in");
    try {
      const supabase = createBrowserSupabaseClient();
      const { error: signInError } = await supabase.auth.signInWithPassword({
        email: values.email,
        password: values.password,
      });
      if (signInError) {
        setError(errorMessageFor("login"));
        setStage("idle");
        return;
      }
      completeBrowserSignIn({
        beforeNavigate: () => flushSync(() => setStage("opening-workspace")),
      });
    } catch {
      setError(errorMessageFor("login"));
      setStage("idle");
    }
  }

  return (
    <form className="space-y-5" onSubmit={handleSubmit}>
      {error ? (
        <StatusMessage id="login-error" label="Échec de la connexion" tone="critical">
          {error}
        </StatusMessage>
      ) : null}
      {fields.map((field) => (
        <TextField
          key={field.id}
          autoComplete={field.autoComplete}
          describedBy={error ? "login-error" : undefined}
          disabled={pending || !hydrated}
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
      <Button variant="unstyled"
        aria-busy={pending}
        className={FORM_SUBMIT_CLASS}
        disabled={pending || !hydrated}
        type="submit"
      >
        {label}
        <ArrowRight aria-hidden="true" className="ml-2 size-4 shrink-0" />
      </Button>
      <p aria-live="polite" className="sr-only" role="status">
        {pending ? label : ""}
      </p>
      <Link
        className={`${TEXT_LINK_CLASS} w-full`}
        href="/forgot-password"
        onClick={() => rememberRecoveryEmail(values.email ?? "")}
        prefetch={false}
      >
        Mot de passe oublié ?
      </Link>
    </form>
  );
}
