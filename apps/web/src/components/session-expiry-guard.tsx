"use client";

import { AlertDialog } from "radix-ui";
import { useCallback, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { createPortal, flushSync } from "react-dom";

import { Button } from "@/components/ui/button";
import { dialogClass, overlayClass } from "@/components/ui/dialog";
import { REAUTHENTICATE_PATH } from "@/lib/auth/auth-flow";
import { monitorSessionExpiry, type SessionExpiryMonitor, type SessionPhase } from "@/lib/auth/session-expiry";
import { currentSessionRevision, observeSessionRevision } from "@/lib/auth/session-revision";
import { cn } from "@/lib/utils";

export interface SessionExpiryCopy {
  language: "fr" | "en";
  idleTitle: string;
  idleDetail: (time: string) => string;
  absoluteTitle: string;
  absoluteDetail: (time: string) => string;
  stay: string;
  staying: string;
  understood: string;
  logout: string;
  failed: string;
  endedTitle: string;
  endedDetail: string;
  signIn: string;
  unavailableTitle: string;
  unavailableDetail: string;
  retry: string;
  retrying: string;
}

const FRENCH_COPY: SessionExpiryCopy = {
  language: "fr",
  idleTitle: "Êtes-vous toujours là ?",
  idleDetail: (time) => `Sans réponse de votre part, votre session se fermera à ${time}.`,
  absoluteTitle: "Votre session se termine bientôt",
  absoluteDetail: (time) => `Elle se fermera à ${time}, après 8 heures. Enregistrez votre travail, puis reconnectez-vous.`,
  stay: "Rester connecté",
  staying: "Prolongation…",
  understood: "J’ai compris",
  logout: "Se déconnecter",
  failed: "La session n’a pas pu être prolongée. Vérifiez votre connexion, puis réessayez.",
  endedTitle: "Votre session est terminée",
  endedDetail: "Reconnectez-vous pour continuer.",
  signIn: "Se reconnecter",
  unavailableTitle: "Votre session n’a pas pu être vérifiée",
  unavailableDetail: "Vérifiez votre connexion, puis réessayez. Votre page reste masquée en attendant.",
  retry: "Réessayer",
  retrying: "Vérification…",
};

function SessionEndedScreen({ copy, revision }: { copy: SessionExpiryCopy; revision: string | null }) {
  const form = useRef<HTMLFormElement>(null);

  useEffect(() => {
    function leave() {
      if (!navigator.onLine) return;
      if (currentSessionRevision() === revision) form.current?.requestSubmit();
      else window.location.reload();
    }
    function onPageShow(event: PageTransitionEvent) {
      if (event.persisted) window.location.reload();
    }
    leave();
    window.addEventListener("online", leave);
    window.addEventListener("pageshow", onPageShow);
    return () => {
      window.removeEventListener("online", leave);
      window.removeEventListener("pageshow", onPageShow);
    };
  }, [revision]);

  return createPortal(
    <div className="pointer-events-auto fixed inset-0 z-60 flex flex-col items-center justify-center gap-6 bg-background px-6 text-center text-foreground" lang={copy.language}>
      <div role="alert">
        <p className="text-xl font-semibold tracking-tight">{copy.endedTitle}</p>
        <p className="mt-2 text-muted-foreground">{copy.endedDetail}</p>
      </div>
      <form ref={form} method="POST" action="/logout">
        <Button size="operational" type="submit">{copy.signIn}</Button>
      </form>
    </div>,
    document.body,
  );
}

function SessionUnavailableScreen({ copy, onRetry }: { copy: SessionExpiryCopy; onRetry: () => Promise<void> }) {
  const [retrying, setRetrying] = useState(false);

  async function retry() {
    if (retrying) return;
    setRetrying(true);
    await onRetry();
    setRetrying(false);
  }

  return createPortal(
    <div className="pointer-events-auto fixed inset-0 z-60 flex flex-col items-center justify-center gap-6 bg-background px-6 text-center text-foreground" lang={copy.language}>
      <div role="alert">
        <p className="text-xl font-semibold tracking-tight">{copy.unavailableTitle}</p>
        <p className="mt-2 text-muted-foreground">{copy.unavailableDetail}</p>
      </div>
      <div className="flex flex-col gap-2 sm:flex-row-reverse">
        <Button aria-disabled={retrying} size="operational" type="button" onClick={() => void retry()}>
          {retrying ? copy.retrying : copy.retry}
        </Button>
        <form method="POST" action="/logout">
          <Button className="w-full" size="operational" type="submit" variant="outline">{copy.logout}</Button>
        </form>
      </div>
    </div>,
    document.body,
  );
}

function SessionWarning({ copy, phase, onStay, onDismiss }: {
  copy: SessionExpiryCopy;
  phase: Extract<SessionPhase, { kind: "warning" }>;
  onStay: () => Promise<boolean>;
  onDismiss: () => void;
}) {
  const [staying, setStaying] = useState(false);
  const [failed, setFailed] = useState(false);
  const idle = phase.cause === "idle";
  const time = new Date(phase.endsAt).toLocaleTimeString(copy.language, { hour: "2-digit", minute: "2-digit", hourCycle: "h23" });

  async function stay() {
    if (staying) return;
    setStaying(true);
    setFailed(false);
    const renewed = await onStay();
    setStaying(false);
    setFailed(!renewed);
  }

  return (
    <AlertDialog.Root open onOpenChange={(open) => {
      if (open) return;
      if (idle) void stay();
      else onDismiss();
    }}>
      <AlertDialog.Portal>
        <AlertDialog.Overlay className={cn(overlayClass, "z-50")} />
        <AlertDialog.Content className={cn(dialogClass, "sm:max-w-md")} lang={copy.language}>
          <AlertDialog.Title className="text-xl font-semibold tracking-tight">{idle ? copy.idleTitle : copy.absoluteTitle}</AlertDialog.Title>
          <AlertDialog.Description className="mt-2 text-sm leading-relaxed text-muted-foreground">
            {idle ? copy.idleDetail(time) : copy.absoluteDetail(time)}
          </AlertDialog.Description>
          {failed ? <p className="mt-3 text-sm text-destructive" role="alert">{copy.failed}</p> : null}
          <div className="mt-5 flex flex-col gap-2 sm:flex-row-reverse">
            <AlertDialog.Cancel asChild>
              <Button aria-disabled={staying} size="operational" type="button">
                {idle ? (staying ? copy.staying : copy.stay) : copy.understood}
              </Button>
            </AlertDialog.Cancel>
            <form method="POST" action="/logout">
              <Button className="w-full" size="operational" type="submit" variant="outline">{copy.logout}</Button>
            </form>
          </div>
        </AlertDialog.Content>
      </AlertDialog.Portal>
    </AlertDialog.Root>
  );
}

export function SessionExpiryGuard({ children, copy = FRENCH_COPY, reloadOnSessionChange = false }: {
  children: ReactNode;
  copy?: SessionExpiryCopy;
  reloadOnSessionChange?: boolean;
}) {
  const [phase, setPhase] = useState<SessionPhase>({ kind: "active" });
  const [endedRevision, setEndedRevision] = useState<string | null>(null);
  const [dismissedEnd, setDismissedEnd] = useState<number | null>(null);
  const monitor = useRef<SessionExpiryMonitor | null>(null);

  useLayoutEffect(() => {
    const current = monitorSessionExpiry((next) => {
      if (next.kind !== "expired") {
        setPhase(next);
        return;
      }
      const showEnd = () => {
        setEndedRevision(currentSessionRevision());
        setPhase(next);
      };
      if (monitor.current) flushSync(showEnd);
      else showEnd();
    });
    monitor.current = current;
    return () => {
      monitor.current = null;
      current.stop();
    };
  }, []);

  useEffect(() => {
    if (!reloadOnSessionChange) return;
    const opened = currentSessionRevision();
    return observeSessionRevision(() => {
      if (currentSessionRevision() !== opened) window.location.reload();
    });
  }, [reloadOnSessionChange]);

  useEffect(() => {
    if (phase.kind === "refused") window.location.replace(REAUTHENTICATE_PATH);
  }, [phase.kind]);

  const retry = useCallback(async () => monitor.current?.retry(), []);
  const stay = useCallback(async () => await monitor.current?.renew() !== "failed", []);

  if (phase.kind === "checking" || phase.kind === "refused") return null;
  if (phase.kind === "unavailable") return <SessionUnavailableScreen copy={copy} onRetry={retry} />;
  if (phase.kind === "expired") return <SessionEndedScreen copy={copy} revision={endedRevision} />;
  return (
    <>
      {children}
      {phase.kind === "warning" && dismissedEnd !== phase.endsAt ? (
        <SessionWarning
          key={phase.cause}
          copy={copy}
          phase={phase}
          onStay={stay}
          onDismiss={() => setDismissedEnd(phase.endsAt)}
        />
      ) : null}
    </>
  );
}
