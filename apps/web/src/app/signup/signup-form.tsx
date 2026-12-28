"use client";

import { Button } from "@/components/ui/button";
import { useEffect, useState, useSyncExternalStore } from "react";
import type { FormEvent } from "react";
import { useRouter } from "next/navigation";

import { SECONDARY_ACTION_CLASS } from "@/components/actions";
import { StateCardView } from "@/components/state-card";
import { StatusMessage } from "@/components/status";
import { CredentialForm } from "@/components/credential-form";
import { createBrowserSupabaseClient } from "@/lib/supabase/client";
import { postAuthDestination } from "@/lib/auth/auth-flow";
import { SESSION_REVISION_COOKIE, publishSessionChange } from "@/lib/auth/session-revision";
import { submitSignup } from "@/lib/auth/signup-submit";
import {
  hasPendingInvitation, readPendingInvitation,
  subscribePendingInvitation, readPendingInvitationSnapshot,
} from "@/lib/invitations/pending-invitation-browser";
import { checkInvitationAccount } from "@/lib/invitations/account-eligibility";
import {
  confirmationState,
  errorMessageFor,
  signedInNotice,
  submitLabel,
} from "@/lib/ui/auth";
import { TRIAL_REQUEST_LABEL, TRIAL_REQUEST_PATH } from "@/lib/ui/demo-request";

/**
 * Account creation with `supabase.auth.signUp` on the publishable browser
 * client. There is no service-role key, no Supabase admin API call, no browser
 * secret, and no direct write to a Gymtrack business table — membership is
 * created exclusively by `POST /v1/staff-invitations/accept` on the server,
 * behind the NestJS authorization boundary.
 *
 * Messaging is deliberately neutral. Provider errors are never surfaced,
 * verbatim or paraphrased, because common "user already registered" messages
 * turn signup into an account-existence oracle.
 *
 * `emailRedirectTo` points only at the application callback and never embeds an
 * invitation token or a return target — both would put a one-time secret, or an
 * attacker-controlled destination, into a query string.
 *
 * Presentation: fields, labels, hints and every string come from `@/lib/ui/auth`.
 * The confirmation-required outcome is a state of its own rather than a message
 * wedged under the form, and it can be dismissed to change the address.
 */
export default function SignupForm({ authenticated }: { authenticated: boolean }) {
  const router = useRouter();
  const invitation = useSyncExternalStore(subscribePendingInvitation, readPendingInvitationSnapshot, () => "unknown");
  const [values, setValues] = useState<Record<string, string>>({ email: "", password: "" });
  const [message, setMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState(false);

  // An already signed-in visitor must not start a second signup/session flow.
  // Pending invitation takes priority so the invitation is not stranded.
  useEffect(() => {
    if (!authenticated) return;
    router.replace(postAuthDestination(hasPendingInvitation()));
  }, [authenticated, router]);

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError(null);
    setMessage(null);
    setPending(true);
    try {
      const result = await submitSignup({
        email: values.email,
        password: values.password,
        origin: window.location.origin,
        // Read again at submit time: the invite fragment may have been captured
        // since this form mounted.
        hasPendingInvitation: hasPendingInvitation(),
        supabase: createBrowserSupabaseClient(),
        verifyInvitation: async (email) => {
          const pendingInvitation = readPendingInvitation();
          if (pendingInvitation.status !== "pending") return "invalid";
          const status = await checkInvitationAccount(pendingInvitation.invitation.token, email);
          if (status === "unavailable") setError("Le service d’invitation est indisponible. Réessayez dans un instant ; votre invitation est conservée.");
          return status;
        },
      });
      if (result.kind === "failed") {
        setError((current) => current ?? result.message);
        return;
      }
      if (result.kind === "session-established") {
        const secure = window.location.protocol === "https:" ? "; secure" : "";
        document.cookie = `${SESSION_REVISION_COOKIE}=${crypto.randomUUID()}; path=/; samesite=lax${secure}`;
        publishSessionChange();
        router.replace(result.destination);
        return;
      }
      setMessage(result.message);
    } catch {
      setError(errorMessageFor("signup"));
    } finally {
      setPending(false);
    }
  }

  if (authenticated) {
    return (
      <StatusMessage label="Déjà connecté" tone="info">
        {signedInNotice()}
      </StatusMessage>
    );
  }

  if (invitation !== "present") {
    return <StateCardView headingId="invitation-required" state={{
      status: "Invitation nécessaire", tone: "info", title: "Ouvrez votre lien d’invitation",
      description: "La création d’un compte demande une invitation valable et encore en attente. Pour ouvrir une nouvelle salle, demandez un essai gratuit.",
      actions: [{ href: TRIAL_REQUEST_PATH, label: TRIAL_REQUEST_LABEL, emphasis: "primary" },
        { href: "/login", label: "Se connecter", emphasis: "secondary" }],
    }} />;
  }

  if (message) {
    const confirmation = confirmationState(message);
    return (
      <StateCardView
        headingId="signup-confirmation"
        state={{
          status: confirmation.label,
          tone: confirmation.tone,
          title: confirmation.heading,
          description: confirmation.description,
          steps: confirmation.steps,
          actions: [{ href: "/login", label: "Se connecter", emphasis: "secondary" }],
        }}
      >
        <Button variant="unstyled"
          className={`${SECONDARY_ACTION_CLASS} mt-5`}
          type="button"
          onClick={() => setMessage(null)}
        >
          Utiliser une autre adresse e-mail
        </Button>
      </StateCardView>
    );
  }

  return (
    <CredentialForm
      screen="signup"
      error={error}
      values={values}
      onFieldChange={(name, value) => setValues((current) => ({ ...current, [name]: value }))}
      onSubmit={handleSubmit}
      pending={pending}
      disabled={pending}
      label={submitLabel("signup", pending)}
    />
  );
}