"use client";

import { Bell, Megaphone, X } from "lucide-react";
import { Popover } from "radix-ui";
import { useEffect, useEffectEvent, useRef, useState } from "react";
import { subscribeAnnouncementChanges } from "@/lib/announcements/refresh";
import { subscribeAnnouncementRealtime, type AnnouncementDelivery } from "@/lib/announcements/realtime";
import { nextAnnouncementRefreshAt } from "@/lib/announcements/schedule";
import { currentSessionRevision, observeSessionRevision, STALE_ATTRIBUTE } from "@/lib/auth/session-revision";
import { WORKSPACE_RESUMED_EVENT } from "@/lib/auth/workspace-resume";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { announcementSchedule, receivedBefore, type WorkspaceProjection } from "./dashboard-navigation-model";
import { loadNotificationCount, loadNotifications, markAnnouncementRead } from "./load-notifications";
import { withReading } from "./notification-readings";

type Feed = Awaited<ReturnType<typeof loadNotifications>>;
type Count = Awaited<ReturnType<typeof loadNotificationCount>>;

const MAX_TIMER_MS = 2_147_483_647;

type Synced = { context: string; at: number; failed: boolean };

export function useNotifications(workspace: WorkspaceProjection | null) {
  const organizationId = workspace?.organizationId;
  const revision = workspace?.sessionRevision ?? null;
  const context = JSON.stringify([organizationId, revision, workspace?.signedInEmail, workspace?.role, workspace?.siteScope]);
  const [invalidated, setInvalidated] = useState<string>();
  const [opened, setOpened] = useState<string>();
  const [attempt, setAttempt] = useState(0);
  const [result, setResult] = useState<{ context: string; summary: Count; feed?: Feed }>();
  const [lapsed, setLapsed] = useState<string>();
  const synced = useRef<Synced | null>(null);
  const expiry = useRef<{ context: string; at: number } | null>(null);
  const countRequest = useRef<{ context: string; pending: Promise<Count> } | null>(null);
  const requestedRef = useRef(false);
  const triggerRefreshRef = useRef<((immediate?: boolean) => void) | null>(null);
  const seed = workspace?.announcementSummary;
  const seedKey = seed === undefined ? undefined : JSON.stringify([context, seed]);
  const [seenSeed, setSeenSeed] = useState(seedKey);
  const seeded = useRef<string | undefined>(undefined);
  const [lastReading, setLastReading] = useState<Readonly<Record<string, number>>>({});
  const outdated = receivedBefore(seed, lastReading[context]);
  const initialSummary = useEffectEvent(() => ({ key: seedKey, summary: outdated ? null : seed }));
  const saving = useRef(new Set<string>());
  const traffic = useRef({ context, arrivals: 0, refreshing: false });
  const active = invalidated !== context && seed !== null;
  const requested = active && opened === context;
  useEffect(() => {
    requestedRef.current = requested;
  }, [requested]);
  if (seedKey !== seenSeed) {
    setSeenSeed(seedKey);
    if (seed) {
      setLapsed(undefined);
      setResult(previous => outdated && previous?.context === context && previous.summary ? previous : {
        context, summary: seed, feed: previous?.context === context ? previous.feed : undefined,
      });
    }
  }
  if (result && (!active || result.context !== context)) setResult(undefined);

  useEffect(() => {
    if (!active || synced.current?.context !== context) synced.current = null;
    if (!active || countRequest.current?.context !== context) countRequest.current = null;
    if (!active || expiry.current?.context !== context) expiry.current = null;
    traffic.current = { context, arrivals: traffic.current.arrivals + 1, refreshing: false };
    if (!organizationId || !active) return;
    const id = organizationId;
    let generation = 0;
    let timer: number | undefined;
    let delivery: AnnouncementDelivery = "degraded";

    function clearTimer() {
      window.clearTimeout(timer);
      timer = undefined;
    }

    function cancel() {
      generation++;
      traffic.current.refreshing = false;
      clearTimer();
    }

    function usable() {
      return document.visibilityState === "visible" && !document.documentElement.hasAttribute(STALE_ATTRIBUTE);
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

    function markLapsed() {
      if (expiry.current?.context === context && expiry.current.at <= Date.now()) setLapsed(context);
    }

    function publish(next: { context: string; summary: Count; feed?: Feed }) {
      const now = Date.now();
      traffic.current.arrivals++;
      traffic.current.refreshing = false;
      setResult(next);
      setLapsed(undefined);
      expiry.current = next.summary?.refreshAfterMs ? { context, at: now + next.summary.refreshAfterMs } : null;
      synced.current = { context, at: now, failed: !next.summary };
    }

    function plannedAt() {
      return nextAnnouncementRefreshAt({
        now: Date.now(),
        synced: synced.current?.context === context ? synced.current : null,
        expiresAt: expiry.current?.context === context ? expiry.current.at : null,
        live: delivery === "live",
      });
    }

    function arm(immediate = false) {
      clearTimer();
      if (!usable() || !authorized()) return;
      const at = immediate ? Date.now() : plannedAt();
      if (at === null) return;
      timer = window.setTimeout(refresh, Math.min(MAX_TIMER_MS, Math.max(0, at - Date.now())));
    }

    function current(token: number) {
      return token === generation && usable() && authorized();
    }

    async function refresh() {
      timer = undefined;
      if (!usable() || !authorized()) return;
      markLapsed();
      const token = ++generation;
      traffic.current.refreshing = true;
      if (requestedRef.current) {
        const feed = await loadNotifications(id, revision).catch(() => null);
        if (!current(token)) return;
        if (feed === undefined) {
          setInvalidated(context);
          return;
        }
        if (feed !== null) {
          countRequest.current = null;
          const summary = {
            total: feed.total, unread: feed.unread, important: feed.important, refreshAfterMs: feed.refreshAfterMs,
          };
          publish({ context, summary, feed });
          arm();
          return;
        }
        setResult(previous => ({
          context,
          summary: previous?.context === context ? previous.summary : null,
          feed: null,
        }));
        const fallback = await fetchCount();
        if (!current(token)) return;
        if (fallback === undefined) {
          setInvalidated(context);
          return;
        }
        const summary = fallback && {
          total: fallback.total, unread: fallback.unread, important: fallback.important, refreshAfterMs: fallback.refreshAfterMs,
        };
        publish({ context, summary, feed: null });
        arm();
        return;
      }
      const response = await fetchCount();
      if (!current(token)) return;
      if (response === undefined) {
        setInvalidated(context);
        return;
      }
      const summary = response && {
        total: response.total, unread: response.unread, important: response.important, refreshAfterMs: response.refreshAfterMs,
      };
      publish({ context, summary, feed: undefined });
      arm();
    }

    function restart() {
      cancel();
      synced.current = null;
      countRequest.current = null;
      setResult(undefined);
      setLapsed(context);
      arm(true);
    }

    function invalidate() {
      restart();
    }

    function onDelivery(next: AnnouncementDelivery, connectedAt: number | null) {
      delivery = next;
      const last = synced.current?.context === context ? synced.current : null;
      if (next === "live" && connectedAt !== null && (!last || last.at < connectedAt)) {
        invalidate();
        return;
      }
      arm();
    }

    function resume() {
      cancel();
      if (!usable() || !authorized()) return;
      markLapsed();
      arm(requestedRef.current || (synced.current?.context === context && synced.current.failed));
    }

    const initial = initialSummary();
    if (!requestedRef.current && initial.summary && initial.key !== seeded.current) {
      seeded.current = initial.key;
      const { receivedAt, expiresAt } = announcementSchedule(initial.summary, Date.now());
      synced.current = { context, at: receivedAt, failed: false };
      expiry.current = expiresAt === null ? null : { context, at: expiresAt };
    }
    triggerRefreshRef.current = (immediate = true) => {
      cancel();
      if (!usable() || !authorized()) return;
      arm(immediate);
    };
    const stopSession = observeSessionRevision(authorized);
    const stopChanges = subscribeAnnouncementChanges(id, restart);
    const stopRealtime = subscribeAnnouncementRealtime(id, revision, invalidate, onDelivery);
    document.addEventListener("visibilitychange", resume);
    window.addEventListener(WORKSPACE_RESUMED_EVENT, resume);
    if (usable()) arm(requestedRef.current);
    return () => {
      triggerRefreshRef.current = null;
      cancel();
      stopSession();
      stopChanges();
      stopRealtime();
      document.removeEventListener("visibilitychange", resume);
      window.removeEventListener(WORKSPACE_RESUMED_EVENT, resume);
    };
  }, [organizationId, revision, context, active, seedKey]);

  const handledTriggerRef = useRef({ context, requested, attempt });

  useEffect(() => {
    if (!organizationId || !active) return;
    const prev = handledTriggerRef.current;
    const contextChanged = prev.context !== context;
    const requestedOpened = requested && (contextChanged || !prev.requested);
    const requestedClosed = !requested && !contextChanged && prev.requested;
    const attemptIncremented = attempt > 0 && (contextChanged ? attempt !== prev.attempt : attempt > prev.attempt);
    handledTriggerRef.current = { context, requested, attempt };
    if (requestedOpened || attemptIncremented) {
      triggerRefreshRef.current?.(true);
    } else if (requestedClosed) {
      triggerRefreshRef.current?.(false);
    }
  }, [organizationId, revision, context, active, requested, attempt]);

  const current = active && result?.context === context ? result : undefined;
  const summary = current ? current.summary : active ? seed : undefined;

  async function markRead(item: { id: string; read: boolean | null }) {
    const key = `${context}:${item.id}`;
    if (!organizationId || item.read !== false || saving.current.has(key)) return;
    saving.current.add(key);
    const { arrivals, refreshing } = traffic.current;
    setResult(previous => {
      const known = previous ?? { context, summary: seed };
      return known.context === context ? withReading(known, item.id, true) : previous;
    });
    const recorded = await markAnnouncementRead(organizationId, revision, item.id).catch(() => false);
    saving.current.delete(key);
    const now = traffic.current;
    const unchanged = now.context === context && now.arrivals === arrivals;
    if (!recorded) {
      if (unchanged) setResult(previous => previous?.context === context ? withReading(previous, item.id, false) : previous);
      return;
    }
    setLastReading(previous => ({ ...previous, [context]: Date.now() }));
    if (now.context !== context || (unchanged && !refreshing && !now.refreshing)) return;
    countRequest.current = null;
    triggerRefreshRef.current?.(true);
  }

  return {
    active,
    context,
    feed: requested ? current?.feed : undefined,
    unread: lapsed === context ? null : summary?.unread ?? null,
    important: lapsed === context ? undefined : summary?.important,
    ownerSeesReadings: workspace?.role !== "owner",
    markRead,
    onOpenChange: (next: boolean) => {
      setResult(previous => previous && { context: previous.context, summary: previous.summary });
      setOpened(next ? context : undefined);
    },
    retry: () => {
      countRequest.current = null;
      synced.current = null;
      setResult(undefined);
      setLapsed(context);
      setAttempt(previous => previous + 1);
    },
  };
}

function ReadingNotice({ className }: { className: string }) {
  return <p className={cn("text-xs text-muted-foreground", className)}>Le propriétaire de la salle voit quelles annonces vous avez lues.</p>;
}

export function AnnouncementBanner({ item, ownerSeesReadings, markRead }: {
  item: NonNullable<ReturnType<typeof useNotifications>["important"]>;
} & Pick<ReturnType<typeof useNotifications>, "ownerSeesReadings" | "markRead">) {
  return (
    <section aria-label="Annonce importante" className="mx-4 mt-4 rounded-xl border border-primary/40 bg-primary/5 p-4 sm:mx-6 lg:mx-8">
      <div className="flex items-center gap-2 text-sm font-semibold">
        <Megaphone aria-hidden="true" className="size-4" />Annonce importante
      </div>
      <h2 className="mt-1 break-words font-semibold">{item.title}</h2>
      {ownerSeesReadings && item.read !== null ? <ReadingNotice className="mt-1" /> : null}
      <details className="mt-2 text-sm" onToggle={event => { if (event.currentTarget.open) void markRead(item); }}>
        <summary className="cursor-pointer font-medium underline underline-offset-4">Voir l’annonce</summary>
        <p className="mt-2 whitespace-pre-wrap break-words">{item.body}</p>
      </details>
    </section>
  );
}

const dateFormat = new Intl.DateTimeFormat("fr-MA", {
  dateStyle: "medium", timeStyle: "short", timeZone: "Africa/Casablanca",
});

export function NotificationBell({ feed, unread, ownerSeesReadings, markRead, onOpenChange, retry }: ReturnType<typeof useNotifications>) {
  return (
    <Popover.Root onOpenChange={onOpenChange}>
      <Popover.Trigger asChild>
        <Button variant="ghost" size="icon-operational" className="relative shrink-0"
          aria-label={unread ? `Notifications (${unread})` : "Notifications"}>
          <Bell aria-hidden="true" />
          {unread ? (
            <span
              aria-hidden="true"
              className="pointer-events-none absolute top-1 right-1 min-w-4 rounded-full bg-primary px-1 text-xs leading-4 font-semibold text-primary-foreground"
            >
              {unread > 99 ? "99+" : unread}
            </span>
          ) : null}
        </Button>
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Content aria-label="Notifications" sideOffset={8} collisionPadding={12}
          className="z-50 max-h-[min(75dvh,var(--radix-popover-content-available-height))] w-96 max-w-[calc(100vw-1.5rem)] overflow-auto rounded-xl border border-border bg-card text-card-foreground shadow-xl">
          <div className="flex items-center gap-2 border-b border-border px-4 py-2">
            <h2 className="font-semibold">Notifications</h2>
            {unread ? (
              <span className="rounded-full bg-success px-2 py-0.5 text-xs font-medium text-success-foreground">
                {unread} {unread > 1 ? "non lues" : "non lue"}
              </span>
            ) : null}
            <Popover.Close asChild>
              <Button variant="ghost" size="icon-operational" className="ml-auto" aria-label="Fermer"><X aria-hidden="true" /></Button>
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
          {ownerSeesReadings && feed?.items.some(item => item.read !== null) ? <ReadingNotice className="border-b border-border px-4 py-2" /> : null}
          {feed?.items.map(item => (
            <details key={item.id} className="border-b border-border text-sm last:border-0"
              onToggle={event => { if (event.currentTarget.open) void markRead(item); }}>
              <summary className={cn("cursor-pointer break-words p-4 hover:bg-muted focus-visible:outline-ring",
                item.read === false ? "bg-success/40 font-semibold" : "font-medium")}>
                {item.priority === "important" && <strong className="block text-xs">Importante</strong>}
                {item.title}
                <span className="mt-1 flex flex-wrap items-center justify-between gap-x-3 text-xs font-normal text-muted-foreground">
                  <time dateTime={item.publishedAt}>{dateFormat.format(new Date(item.publishedAt))}</time>
                  {item.read === null ? null : item.read ? <span>Lue</span> : (
                    <span className="inline-flex items-center gap-1.5 font-semibold text-foreground">
                      <span aria-hidden="true" className="size-2 rounded-full bg-primary" />Non lue
                    </span>
                  )}
                </span>
              </summary>
              <p className="px-4 pb-4 whitespace-pre-wrap break-words">{item.body}</p>
            </details>
          ))}
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  );
}
