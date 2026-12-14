"use client";

import { Bell, X } from "lucide-react";
import { Popover } from "radix-ui";
import { useEffect, useState } from "react";
import { currentSessionRevision } from "@/lib/auth/session-revision";
import { Button } from "@/components/ui/button";
import type { WorkspaceProjection } from "./dashboard-navigation-model";
import { loadNotifications } from "./load-notifications";

type Feed = Awaited<ReturnType<typeof loadNotifications>>;

export function useNotifications(workspace: WorkspaceProjection | null) {
  const organizationId = workspace?.organizationId;
  const revision = workspace?.sessionRevision ?? null;
  const context = JSON.stringify([organizationId, revision, workspace?.signedInEmail, workspace?.role]);
  const [invalidated, setInvalidated] = useState<string>();
  const [attempt, setAttempt] = useState(0);
  const [result, setResult] = useState<{ context: string; attempt: number; feed: Feed }>();

  const active = invalidated !== context;
  if (result && (!active || result.context !== context)) setResult(undefined);

  useEffect(() => {
    if (!organizationId || !active) return;
    let current = true;
    function checkSession() {
      if (current && currentSessionRevision() !== revision) {
        current = false;
        setInvalidated(context);
      }
      return current;
    }
    function complete(feed: Feed) {
      if (checkSession()) setResult({ context, attempt, feed });
    }
    if (!checkSession()) return;
    window.cookieStore?.addEventListener("change", checkSession);
    window.addEventListener("pageshow", checkSession);
    window.addEventListener("focus", checkSession);
    document.addEventListener("visibilitychange", checkSession);
    const timer = window.setTimeout(() => {
      void loadNotifications(organizationId, revision).then(complete, () => complete(null));
    }, 0);
    return () => {
      current = false;
      window.clearTimeout(timer);
      window.cookieStore?.removeEventListener("change", checkSession);
      window.removeEventListener("pageshow", checkSession);
      window.removeEventListener("focus", checkSession);
      document.removeEventListener("visibilitychange", checkSession);
    };
  }, [organizationId, revision, context, attempt, active]);

  return {
    active,
    context,
    feed: result?.context === context && result.attempt === attempt ? result.feed : undefined,
    retry: () => setAttempt(previous => previous + 1),
  };
}

const dateFormat = new Intl.DateTimeFormat("fr-MA", {
  dateStyle: "medium", timeStyle: "short", timeZone: "Africa/Casablanca",
});

export function NotificationBell({ feed, retry }: ReturnType<typeof useNotifications>) {
  return (
    <Popover.Root>
      <Popover.Trigger asChild>
        <Button variant="ghost" size="icon-operational" className="relative size-9 shrink-0"
          aria-label={feed?.total ? `Notifications (${feed.total})` : "Notifications"}>
          <Bell aria-hidden="true" />
          {feed?.total ? (
            <span className="absolute -top-1 -right-1 min-w-4 rounded-full bg-primary px-1 text-xs font-semibold text-primary-foreground">
              {feed.total > 99 ? "99+" : feed.total}
            </span>
          ) : null}
        </Button>
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Content aria-label="Notifications" sideOffset={8} collisionPadding={12}
          className="z-50 max-h-[min(75dvh,var(--radix-popover-content-available-height))] w-96 max-w-[calc(100vw-1.5rem)] overflow-auto rounded-xl border border-border bg-card text-card-foreground shadow-xl">
          <div className="flex items-center justify-between border-b border-border px-4 py-2">
            <h2 className="font-semibold">Notifications</h2>
            <Popover.Close asChild>
              <Button variant="ghost" size="icon-operational" aria-label="Fermer"><X aria-hidden="true" /></Button>
            </Popover.Close>
          </div>
          {feed === undefined ? <p className="p-4 text-sm" role="status">Chargement…</p> : null}
          {feed === null ? (
            <div className="space-y-3 p-4 text-sm" role="alert">
              <p>Notifications indisponibles.</p>
              <Button variant="outline" onClick={retry}>Réessayer</Button>
            </div>
          ) : null}
          {feed?.total === 0 ? <p className="p-4 text-sm text-muted-foreground">Aucune annonce active.</p> : null}
          {feed && feed.total > feed.items.length ? <p className="p-4 text-sm">Les 20 dernières annonces</p> : null}
          {feed?.items.map(item => (
            <details key={item.id} className="border-b border-border text-sm last:border-0">
              <summary className="cursor-pointer break-words p-4 font-medium hover:bg-muted focus-visible:outline-ring">
                {item.title}
                <time className="mt-1 block text-xs font-normal text-muted-foreground" dateTime={item.publishedAt}>
                  {dateFormat.format(new Date(item.publishedAt))}
                </time>
              </summary>
              <p className="px-4 pb-4 whitespace-pre-wrap break-words">{item.body}</p>
            </details>
          ))}
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  );
}
