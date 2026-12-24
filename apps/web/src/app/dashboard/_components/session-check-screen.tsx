"use client";

import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { createPortal } from "react-dom";
import { ShieldCheck, WifiOff } from "lucide-react";

import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { DashboardBrand } from "./dashboard-brand";
import {
  SESSION_CHECK_SCREEN_DELAY_MS,
  SESSION_CHECK_SLOW_MS,
  sessionCheckMessage,
  type SessionCheckProgress,
} from "./session-check-state";

function subscribeToConnection(onChange: () => void) {
  window.addEventListener("online", onChange);
  window.addEventListener("offline", onChange);
  return () => {
    window.removeEventListener("online", onChange);
    window.removeEventListener("offline", onChange);
  };
}

export function SessionCheckScreen({ attempt, failed, onRetry }: {
  attempt: number;
  failed: boolean;
  onRetry: () => void;
}) {
  const screen = useRef<HTMLDivElement>(null);
  const offline = useSyncExternalStore(subscribeToConnection, () => !navigator.onLine, () => false);
  const [firstAttempt] = useState(attempt);
  const [reached, setReached] = useState<{ attempt: number; progress: SessionCheckProgress } | null>(null);
  const [announcing, setAnnouncing] = useState(false);
  const waiting = attempt === firstAttempt ? "covered" : "checking";
  const message = announcing ? sessionCheckMessage({
    offline,
    failed,
    progress: reached?.attempt === attempt ? reached.progress : waiting,
  }) : null;

  useEffect(() => {
    const ready = window.setTimeout(() => setAnnouncing(true), 0);
    return () => window.clearTimeout(ready);
  }, []);

  useEffect(() => {
    const show = window.setTimeout(() => setReached({ attempt, progress: "checking" }), SESSION_CHECK_SCREEN_DELAY_MS);
    const slow = window.setTimeout(() => setReached({ attempt, progress: "slow" }), SESSION_CHECK_SLOW_MS);
    return () => {
      window.clearTimeout(show);
      window.clearTimeout(slow);
    };
  }, [attempt]);

  useEffect(() => {
    const node = screen.current;
    if (!node) return;
    function keepInside(event: Event) {
      event.stopPropagation();
    }
    function keepHiddenDialogOpen(event: KeyboardEvent) {
      if (event.key === "Escape") event.stopImmediatePropagation();
    }
    node.addEventListener("pointerdown", keepInside);
    node.addEventListener("focusin", keepInside);
    window.addEventListener("keydown", keepHiddenDialogOpen, true);
    return () => {
      node.removeEventListener("pointerdown", keepInside);
      node.removeEventListener("focusin", keepInside);
      window.removeEventListener("keydown", keepHiddenDialogOpen, true);
    };
  }, []);

  const Icon = offline ? WifiOff : ShieldCheck;
  return createPortal(
    <div
      ref={screen}
      className="pointer-events-auto fixed inset-0 z-60 flex flex-col overflow-y-auto bg-background text-foreground"
      lang="fr"
    >
      {message ? <div className="border-b border-border px-5 py-4"><DashboardBrand /></div> : null}
      <div className="mx-auto flex w-full max-w-md flex-1 flex-col items-center justify-center gap-6 px-6 py-10 text-center">
        <div role="status">
          {message ? (
            <>
              <Icon aria-hidden="true" className="mx-auto size-10 text-primary" />
              <p className="mt-5 text-xl font-semibold tracking-tight">{message.title}</p>
              <p className="mt-2 leading-relaxed text-muted-foreground">{message.detail}</p>
            </>
          ) : null}
        </div>
        {message?.retry ? (
          <Button type="button" size="operational" variant="outline" className="w-full" onClick={onRetry}>Réessayer</Button>
        ) : null}
        {message && !message.retry ? (
          <div aria-hidden="true" className="flex w-full flex-col items-center gap-3">
            <Skeleton className="h-3 w-full" />
            <Skeleton className="h-3 w-2/3" />
          </div>
        ) : null}
      </div>
    </div>,
    document.body,
  );
}
