"use client";

import { useState, useSyncExternalStore } from "react";
import type { FormEvent } from "react";
import { flushSync } from "react-dom";
import { ArrowRight } from "lucide-react";
import Link from "next/link";

import { TEXT_LINK_CLASS } from "@/components/actions";
import { CredentialForm } from "@/components/credential-form";
import { createBrowserSupabaseClient } from "@/lib/supabase/client";
import { completeBrowserSignIn } from "@/lib/auth/post-sign-in";
import { errorMessageFor, submitLabel } from "@/lib/ui/auth";
import { rememberRecoveryEmail } from "@/lib/auth/password-recovery";

function subscribeToHydration() {
  return () => undefined;
}

export default function LoginForm() {
  const hydrated = useSyncExternalStore(subscribeToHydration, () => true, () => false);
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
    <CredentialForm
      screen="login"
      error={error}
      values={values}
      onFieldChange={(name, value) => setValues((current) => ({ ...current, [name]: value }))}
      onSubmit={handleSubmit}
      pending={pending}
      disabled={pending || !hydrated}
      label={label}
      submitIcon={<ArrowRight aria-hidden="true" className="ml-2 size-4 shrink-0" />}
    >
      <Link
        className={`${TEXT_LINK_CLASS} w-full`}
        href="/forgot-password"
        onClick={() => rememberRecoveryEmail(values.email ?? "")}
        prefetch={false}
      >
        Mot de passe oublié ?
      </Link>
    </CredentialForm>
  );
}
