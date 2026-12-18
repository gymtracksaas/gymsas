"use client";

import { Bell, Megaphone, X } from "lucide-react";
import { Popover } from "radix-ui";
import { useEffect, useEffectEvent, useRef, useState } from "react";
import { subscribeAnnouncementChanges } from "@/lib/announcements/refresh";
import { currentSessionRevision, observeSessionRevision, STALE_ATTRIBUTE } from "@/lib/auth/session-revision";
import { WORKSPACE_RESUMED_EVENT } from "@/lib/auth/workspace-resume";
import { Button } from "@/components/ui/button";
import type { WorkspaceProjection } from "./dashboard-navigation-model";
import { loadNotificationCount, loadNotifications } from "./load-notifications";

type Feed = Awaited<ReturnType<typeof loadNotifications>>;
type Count = Awaited<ReturnType<typeof loadNotificationCount>>;

export function useNotifications(workspace: WorkspaceProjection | null) {
  const organizationId = workspace?.organizationId;
  const revision = workspace?.sessionRevision ?? null;
  const context = JSON.stringify([organizationId, revision, workspace?.signedInEmail, workspace?.role, workspace?.siteScope]);
  const [invalidated, setInvalidated] = useState<string>();
  const [opened, setOpened] = useState<string>();
  const [attempt, setAttempt] = useState(0);
  const [result, setResult] = useState<{ context: string; summary: Count; feed?: Feed }>();
  const [lapsed, setLapsed] = useState<string>();
  const nextRefresh = useRef<{ context: string; at: number } | null>(null);
  const expiry = useRef<{ context: string; at: number } | null>(null);
  const countRequest = useRef<{ context: string; pending: Promise<Count> } | null>(null);
  const seed = workspace?.announcementSummary;
  const seedKey = seed === undefined ? undefined : JSON.stringify([context, seed]);
  const [seenSeed, setSeenSeed] = useState(seedKey);
  const seeded = useRef<string | undefined>(undefined);
  const initialSummary = useEffectEvent(() => ({ key: seedKey, summary: seed }));
  const active = invalidated !== context && seed !== null;
  const requested = active && opened === context;
  if (seedKey !== seenSeed) {
    setSeenSeed(seedKey);
    if (seed) {
      setLapsed(undefined);
      setResult(previous => ({
        context, summary: seed, feed: previous?.context === context ? previous.feed : undefined,
      }));
    }
  }
  if (result && (!active || result.context !== context)) setResult(undefined);

  useEffect(() => {
    if (!active || nextRefresh.current?.context !== context) nextRefresh.current = null;
    if (!active || countRequest.current?.context !== context) countRequest.current = null;
    if (!active || expiry.current?.context !== context) expiry.current = null;
    if (!organizationId || !active) return;
    const id = organizationId;
    let generation = 0;
    let timer: number | undefined;

    function cancel() {
      generation++;
      window.clearTimeout(timer);
    }

    function authorized() {
      if (currentSessionRevision() === revision) return true;
      cancel();
      setInvalidated(context);
      return false;
    }

    function fetchCount() {
      if (countRequest.current?.context === context) return countRequest.current.pending;
      const pending = loadNotificationCount(id, revision).catch(() => null);
      const entry = { context, pending };
      countRequest.current = entry;
      void pending.finally(() => {
        if (countRequest.current === entry) countRequest.current = null;
      });
      return pending;
    }

    function expireAfter(summary: Count) {
      expiry.current = summary?.refreshAfterMs ? { context, at: Date.now() + summary.refreshAfterMs } : null;
    }

    function markLapsed() {
      if (expiry.current?.context === context && expiry.current.at <= Date.now()) setLapsed(context);
    }

    function publish(next: { context: string; summary: Count; feed?: Feed }) {
      setResult(next);
      setLapsed(undefined);
      expireAfter(next.summary);
    }

    function schedule(summary: Count) {
      const delay = Math.min(60000, summary?.refreshAfterMs ?? 60000);
      nextRefresh.current = summary ? { context, at: Date.now() + delay } : null;
      timer = window.setTimeout(refresh, delay);
    }

    async function refresh() {
      if (document.visibilityState !== "visible" || document.documentElement.hasAttribute(STALE_ATTRIBUTE) || !authorized()) return;
      markLapsed();
      const token = ++generation;
      if (requested) {
        const feed = await loadNotifications(id, revision).catch(() => null);
        if (token !== generation || document.visibilityState !== "visible" || document.documentElement.hasAttribute(STALE_ATTRIBUTE) || !authorized()) return;
        if (feed === undefined) {
          setInvalidated(context);
          return;
        }
        if (feed !== null) {
          countRequest.current = null;
          const summary = {
            total: feed.total, important: feed.important, refreshAfterMs: feed.refreshAfterMs,
          };
          publish({ context, summary, feed });
          schedule(summary);
          return;
        }
        setResult(previous => ({
          context,
          summary: previous?.context === context ? previous.summary : null,
          feed: null,
        }));
        const fallback = await fetchCount();
        if (token !== generation || document.visibilityState !== "visible" || document.documentElement.hasAttribute(STALE_ATTRIBUTE) || !authorized()) return;
        if (fallback === undefined) {
          setInvalidated(context);
          return;
        }
        const summary = fallback && {
          total: fallback.total, important: fallback.important, refreshAfterMs: fallback.refreshAfterMs,
        };
        publish({ context, summary, feed: null });
        schedule(summary);
        return;
      }
      const response = await fetchCount();
      if (token !== generation || document.visibilityState !== "visible" || document.documentElement.hasAttribute(STALE_ATTRIBUTE) || !authorized()) return;
      if (response === undefined) {
        setInvalidated(context);
        return;
      }
      const summary = response && {
        total: response.total, important: response.important, refreshAfterMs: response.refreshAfterMs,
      };
      publish({ context, summary, feed: undefined });
      schedule(summary);
    }

    function restart() {
      cancel();
      nextRefresh.current = null;
      countRequest.current = null;
      setResult(undefined);
      setLapsed(context);
      if (document.visibilityState === "visible" && !document.documentElement.hasAttribute(STALE_ATTRIBUTE) && authorized()) {
        timer = window.setTimeout(refresh, 0);
      }
    }

    function resume() {
      cancel();
      if (document.visibilityState !== "visible" || document.documentElement.hasAttribute(STALE_ATTRIBUTE) || !authorized()) return;
      markLapsed();
      const delay = !requested && nextRefresh.current ? Math.max(0, nextRefresh.current.at - Date.now()) : 0;
      timer = window.setTimeout(refresh, delay);
    }

    const stopSession = observeSessionRevision(authorized);
    const stopChanges = subscribeAnnouncementChanges(id, restart);
    document.addEventListener("visibilitychange", resume);
    window.addEventListener(WORKSPACE_RESUMED_EVENT, resume);
    const initial = initialSummary();
    if (!requested && initial.summary && initial.key !== seeded.current) {
      seeded.current = initial.key;
      nextRefresh.current = {
        context, at: Date.now() + Math.min(60000, initial.summary.refreshAfterMs ?? 60000),
      };
      expireAfter(initial.summary);
    }
    if (document.visibilityState === "visible" && authorized()) {
      const delay = !requested && nextRefresh.current ? Math.max(0, nextRefresh.current.at - Date.now()) : 0;
      timer = window.setTimeout(refresh, delay);
    }
    return () => {
      cancel();
      stopSession();
      stopChanges();
      document.removeEventListener("visibilitychange", resume);
      window.removeEventListener(WORKSPACE_RESUMED_EVENT, resume);
    };
  }, [organizationId, revision, context, active, requested, attempt, seedKey]);

  const current = active && result?.context === context ? result : undefined;
  const summary = current ? current.summary : active ? seed : undefined;
  return {
    active,
    context,
    feed: requested ? current?.feed : undefined,
    total: summary?.total ?? null,
    important: lapsed === context ? undefined : summary?.important,
    onOpenChange: (next: boolean) => {
      setResult(previous => previous && { context: previous.context, summary: previous.summary });
      setOpened(next ? context : undefined);
    },
    retry: () => {
      countRequest.current = null;
      nextRefresh.current = null;
      setResult(undefined);
      setLapsed(context);
      setAttempt(previous => previous + 1);
    },
  };
}

export function AnnouncementBanner({ item }: { item: NonNullable<ReturnType<typeof useNotifications>["important"]> }) {
  return (
    <section aria-label="Annonce importante" className="mx-4 mt-4 rounded-xl border border-primary/40 bg-primary/5 p-4 sm:mx-6 lg:mx-8">
      <div className="flex items-center gap-2 text-sm font-semibold">
        <Megaphone aria-hidden="true" className="size-4" />Annonce importante
      </div>
      <h2 className="mt-1 break-words font-semibold">{item.title}</h2>
      <details className="mt-2 text-sm">
        <summary className="cursor-pointer font-medium underline underline-offset-4">Voir l’annonce</summary>
        <p className="mt-2 whitespace-pre-wrap break-words">{item.body}</p>
      </details>
    </section>
  );
}

const dateFormat = new Intl.DateTimeFormat("fr-MA", {
  dateStyle: "medium", timeStyle: "short", timeZone: "Africa/Casablanca",
});

export function NotificationBell({ feed, total, onOpenChange, retry }: ReturnType<typeof useNotifications>) {
  return (
    <Popover.Root onOpenChange={onOpenChange}>
      <Popover.Trigger asChild>
        <Button variant="ghost" size="icon-operational" className="relative size-9 shrink-0"
          aria-label={total ? `Notifications (${total})` : "Notifications"}>
          <Bell aria-hidden="true" />
          {total ? (
            <span className="absolute -top-1 -right-1 min-w-4 rounded-full bg-primary px-1 text-xs font-semibold text-primary-foreground">
              {total > 99 ? "99+" : total}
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
                {item.priority === "important" && <strong className="block text-xs">Importante</strong>}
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
