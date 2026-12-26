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
            Mot de passe modifié. Ouverture de votre espace…
          </p>
        ) : state !== null ? (
          <p
            aria-live="polite"
            className="rounded-lg border border-border bg-card p-3 text-sm text-foreground"
            role="status"
          >
            {state.kind === "changed" ? "Mot de passe modifié. Connectez-vous avec votre nouveau mot de passe." : null}
            {state.kind === "expired"
              ? "Ce mot de passe temporaire a expiré. Demandez-en un nouveau à un administrateur de la plateforme."
              : null}
            {state.kind === "rejected"
              ? "Vérifiez votre mot de passe actuel, puis saisissez deux fois le même nouveau mot de passe d’au moins 8 caractères."
              : null}
            {state.kind === "reconciliation_required"
              ? "Un changement de mot de passe précédent doit être confirmé. Actualisez l’état pour le confirmer sans changer de nouveau le mot de passe. S’il reste non confirmé, contactez un administrateur de la plateforme."
              : null}
            {state.kind === "blocked"
              ? "Cette opération sur le mot de passe ne peut pas continuer. Actualisez son état ou contactez un administrateur de la plateforme."
              : null}
            {state.kind === "sign_in" ? "Reconnectez-vous avec votre mot de passe actuel pour continuer." : null}
            {state.kind !== "changed" && (state.code || state.status) ? (
              <span className="mt-2 block">
                Référence : {state.code ?? "REQUEST_FAILED"}
                {state.status ? ` (HTTP ${state.status})` : ""}
              </span>
            ) : null}
            {state.kind === "unavailable"
              ? "Nous n’avons pas pu confirmer le changement de mot de passe. Actualisez l’état ou contactez un administrateur de la plateforme avant d’envoyer un autre mot de passe."
              : null}
          </p>
        ) : null}
        {phase === "opening-workspace" ? null : state?.kind === "changed" ? (
          <a
            className="inline-flex rounded-full bg-primary px-4 py-2 font-semibold text-primary-foreground"
            href="/login"
          >
            Aller à la connexion
          </a>
        ) : state && state.kind !== "rejected" ? (
          <a
            className="inline-flex rounded-full border border-border px-4 py-2 font-semibold text-foreground"
            href={state.kind === "sign_in" ? "/login" : "/start"}
          >
            {state.kind === "sign_in" ? "Aller à la connexion" : "Actualiser l’état"}
          </a>
        ) : mode === "resume" ? (
          <Button
            className="rounded-full bg-primary px-4 py-2 font-semibold text-primary-foreground disabled:opacity-60"
            disabled={pending}
            type="submit"
            variant="unstyled"
          >
            {pending ? "Confirmation du changement…" : "Confirmer le changement déjà demandé"}
          </Button>
        ) : (
          <>
            <label className="block space-y-2 text-sm font-medium text-foreground">
              <span>Mot de passe temporaire actuel</span>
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
              <span>Nouveau mot de passe</span>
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
              <span>Confirmer le nouveau mot de passe</span>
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
              className="rounded-full bg-primary px-4 py-2 font-semibold text-primary-foreground disabled:opacity-60"
              disabled={pending}
              type="submit"
              variant="unstyled"
            >
              {pending ? "Modification du mot de passe…" : "Modifier le mot de passe"}
            </Button>
          </>
        )}
      </form>
    </div>
  );
}
