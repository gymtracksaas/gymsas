"use client";

import { useEffect, useRef, useState } from "react";
import type { FormEvent } from "react";

import { ActionLink, ActionRow, FORM_SUBMIT_CLASS } from "@/components/actions";
import { StatusMessage } from "@/components/status";
import { TextField } from "@/components/text-field";
import { Button } from "@/components/ui/button";
import {
  PASSWORD_RULE_HINT,
  RECOVERY_LIMIT_MESSAGE,
  RECOVERY_SECRET_PATTERN,
  newPasswordProblem,
  postPasswordRecovery,
  recoveryCompletionOutcome,
  type RecoveryCompletionOutcome,
} from "@/lib/auth/password-recovery";
import type { StatusTone } from "@/lib/ui/presentation";

type RetryOutcome = "rejected_password" | "limited" | "unavailable";
type FinalOutcome = Exclude<RecoveryCompletionOutcome, RetryOutcome>;
type Stage = "reading" | "form" | FinalOutcome;

const RETRY_PROBLEMS: Record<RetryOutcome, string> = {
  rejected_password: "Utilisez de 8 à 72 caractères.",
  limited: RECOVERY_LIMIT_MESSAGE,
  unavailable:
    "Le changement de mot de passe est indisponible. Réessayez. Si le lien ne fonctionne plus, demandez-en un nouveau.",
};

const RESULTS: Record<
  FinalOutcome,
  { label: string; tone: StatusTone; message: string; signIn: boolean; newLink: boolean }
> = {
  changed: {
    label: "Terminé",
    tone: "positive",
    message: "Mot de passe modifié. Connectez-vous avec votre nouveau mot de passe.",
    signIn: true,
    newLink: false,
  },
  invalid_link: {
    label: "Lien",
    tone: "caution",
    message: "Ce lien n’est plus valide.",
    signIn: false,
    newLink: true,
  },
  same_password: {
    label: "Non modifié",
    tone: "caution",
    message:
      "Choisissez un mot de passe différent de l’actuel. Ce lien a été utilisé.",
    signIn: false,
    newLink: true,
  },
  not_changed: {
    label: "Non modifié",
    tone: "critical",
    message: "Votre mot de passe n’a pas été modifié. Ce lien a été utilisé.",
    signIn: false,
    newLink: true,
  },
  unknown: {
    label: "Non confirmé",
    tone: "critical",
    message:
      "Nous n’avons pas pu confirmer le changement de votre mot de passe. Essayez de vous connecter avec le nouveau. En cas d’échec, demandez un nouveau lien.",
    signIn: true,
    newLink: true,
  },
};

function isRetryOutcome(outcome: RecoveryCompletionOutcome): outcome is RetryOutcome {
  return outcome in RETRY_PROBLEMS;
}

export default function ResetPasswordForm() {
  const [stage, setStage] = useState<Stage>("reading");
  const [password, setPassword] = useState("");
  const [confirmation, setConfirmation] = useState("");
  const [problem, setProblem] = useState<string | null>(null);
  const [pending, setPending] = useState(false);
  const secret = useRef<string | null>(null);
  const inFlight = useRef(false);
  const result = useRef<HTMLDivElement>(null);
  const label = pending ? "Modification du mot de passe…" : "Modifier le mot de passe";

  useEffect(() => {
    let active = true;
    const capture = () => {
      const fragment = window.location.hash.slice(1);
      const path = window.location.pathname;
      if (fragment) {
        secret.current = fragment;
        window.history.replaceState(window.history.state, "", path);
      }
      const usable = RECOVERY_SECRET_PATTERN.test(secret.current ?? "");
      void Promise.resolve().then(() => {
        if (fragment) window.history.replaceState(null, "", path);
        if (!active) return;
        setProblem(null);
        setStage(usable ? "form" : "invalid_link");
      });
    };
    capture();
    window.addEventListener("hashchange", capture);
    return () => {
      active = false;
      window.removeEventListener("hashchange", capture);
    };
  }, []);

  useEffect(() => {
    if (stage !== "reading" && stage !== "form") result.current?.focus();
  }, [stage]);

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (inFlight.current || secret.current === null) return;
    const found = newPasswordProblem(password, confirmation);
    setProblem(found);
    if (found) return;
    inFlight.current = true;
    setPending(true);
    const outcome = recoveryCompletionOutcome(
      await postPasswordRecovery("/reset-password/submit", {
        secret: secret.current,
        newPassword: password,
      }),
    );
    inFlight.current = false;
    setPending(false);
    if (isRetryOutcome(outcome)) {
      setProblem(RETRY_PROBLEMS[outcome]);
      return;
    }
    secret.current = null;
    setPassword("");
    setConfirmation("");
    setStage(outcome);
  }

  if (stage === "reading") {
    return <p className="text-sm text-muted-foreground" role="status">Ouverture de votre lien…</p>;
  }

  if (stage !== "form") {
    const view = RESULTS[stage];
    return (
      <div className="focus:outline-none" ref={result} tabIndex={-1}>
        <StatusMessage label={view.label} tone={view.tone}>
          {view.message}
        </StatusMessage>
        {stage === "changed" ? (
          <p className="mt-3 text-sm leading-relaxed text-muted-foreground">
            Si la première connexion est refusée, réessayez une fois.
          </p>
        ) : null}
        <ActionRow>
          {view.signIn ? (
            <ActionLink emphasis="primary" href="/login?reauth=1">
              Aller à la connexion
            </ActionLink>
          ) : null}
          {view.newLink ? (
            <ActionLink emphasis={view.signIn ? "secondary" : "primary"} href="/forgot-password">
              Demander un nouveau lien
            </ActionLink>
          ) : null}
        </ActionRow>
      </div>
    );
  }

  const describedBy = problem ? "reset-error" : undefined;
  return (
    <form className="space-y-5" onSubmit={handleSubmit}>
      {problem ? (
        <StatusMessage id="reset-error" label="Non modifié" tone="critical">
          {problem}
        </StatusMessage>
      ) : null}
      <TextField
        autoComplete="new-password"
        describedBy={describedBy}
        disabled={pending}
        hint={PASSWORD_RULE_HINT}
        id="new-password"
        label="Nouveau mot de passe"
        minLength={8}
        name="new-password"
        onChange={setPassword}
        placeholder="Nouveau mot de passe"
        required
        type="password"
        value={password}
      />
      <TextField
        autoComplete="new-password"
        describedBy={describedBy}
        disabled={pending}
        id="confirm-password"
        label="Confirmer le nouveau mot de passe"
        minLength={8}
        name="confirm-password"
        onChange={setConfirmation}
        placeholder="Répétez le nouveau mot de passe"
        required
        type="password"
        value={confirmation}
      />
      <Button
        variant="unstyled"
        aria-busy={pending}
        className={FORM_SUBMIT_CLASS}
        disabled={pending}
        type="submit"
      >
        {label}
      </Button>
      <p aria-live="polite" className="sr-only" role="status">
        {pending ? label : ""}
      </p>
    </form>
  );
}
