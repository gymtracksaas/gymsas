"use client";

import { Bell, X } from "lucide-react";
import Link from "next/link";
import { Popover } from "radix-ui";
import { useRef, useState } from "react";

import { Button } from "@/components/ui/button";
import type { AdminNotification, AdminNotificationPage } from "@/lib/api/admin-notifications";
import { cn } from "@/lib/utils";
import {
  loadAdminNotificationsAction, markAdminNotificationReadAction, markAllAdminNotificationsReadAction,
} from "../notification-actions";

const dateFormat = new Intl.DateTimeFormat("en-GB", { dateStyle: "medium", timeStyle: "short", timeZone: "Africa/Casablanca" });

function withItemRead(page: AdminNotificationPage, id: string, read: boolean): AdminNotificationPage {
  return {
    ...page,
    unread: Math.max(0, page.unread + (read ? -1 : 1)),
    items: page.items.map((item) => (item.id === id ? { ...item, read } : item)),
  };
}

export function AdminNotificationBell({ initialUnread }: { initialUnread: number }) {
  const [page, setPage] = useState<AdminNotificationPage | null>();
  const [unread, setUnread] = useState(initialUnread);
  const [marking, setMarking] = useState<"ready" | "saving" | "failed">("ready");
  const request = useRef(0);

  async function load() {
    const current = ++request.current;
    setPage(undefined);
    setMarking("ready");
    const next = await loadAdminNotificationsAction().catch(() => null);
    if (current !== request.current) return;
    setPage(next);
    if (next) setUnread(next.unread);
  }

  async function open(item: AdminNotification) {
    if (item.read) return;
    const change = (read: boolean) => {
      setUnread((count) => Math.max(0, count + (read ? -1 : 1)));
      setPage((known) => known && withItemRead(known, item.id, read));
    };
    change(true);
    if (!await markAdminNotificationReadAction(item.id).catch(() => false)) change(false);
  }

  async function markAll(until: string) {
    setMarking("saving");
    if (await markAllAdminNotificationsReadAction(until).catch(() => false)) await load();
    else setMarking("failed");
  }

  return (
    <Popover.Root onOpenChange={(next) => { if (next) void load(); else request.current += 1; }}>
      <Popover.Trigger asChild>
        <Button variant="ghost" size="icon-operational" className="relative shrink-0"
          aria-label={unread ? `Notifications (${unread})` : "Notifications"}>
          <Bell aria-hidden="true" />
          {unread ? (
            <span aria-hidden="true"
              className="pointer-events-none absolute top-1 right-1 min-w-4 rounded-full bg-primary px-1 text-xs leading-4 font-semibold text-primary-foreground">
              {unread > 99 ? "99+" : unread}
            </span>
          ) : null}
        </Button>
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Content lang="en" aria-label="Notifications" sideOffset={8} collisionPadding={12}
          className="z-50 max-h-[min(75dvh,var(--radix-popover-content-available-height))] w-96 max-w-[calc(100vw-1.5rem)] overflow-auto rounded-xl border border-border bg-card text-card-foreground shadow-xl">
          <div className="flex items-center gap-2 border-b border-border px-4 py-2">
            <h2 className="font-semibold">Notifications</h2>
            <Popover.Close asChild>
              <Button variant="ghost" size="icon-operational" className="ml-auto" aria-label="Close"><X aria-hidden="true" /></Button>
            </Popover.Close>
          </div>
          {page === undefined ? <p className="p-4 text-sm" role="status">Loading…</p> : null}
          {page === null ? (
            <div className="space-y-3 p-4 text-sm" role="alert">
              <p>Notifications are unavailable.</p>
              <Button variant="outline" onClick={() => void load()}>Try again</Button>
            </div>
          ) : null}
          {page?.items.length === 0 ? <p className="p-4 text-sm text-muted-foreground">No notifications.</p> : null}
          {page?.unread ? (
            <div className="border-b border-border px-4 py-2">
              <Button variant="outline" disabled={marking === "saving"} onClick={() => void markAll(page.asOf)}>
                {marking === "saving" ? "Saving…" : "Mark all as read"}
              </Button>
              {marking === "failed" ? <p role="alert" className="mt-2 text-sm">The notifications were not marked as read. Try again.</p> : null}
            </div>
          ) : null}
          {page?.hasMore ? <p className="p-4 text-sm">The 20 latest notifications</p> : null}
          {page?.items.map((item) => (
            <Popover.Close asChild key={item.id}>
              <Link href={item.link} prefetch={false} onClick={() => void open(item)}
                className={cn("block break-words border-b border-border p-4 text-sm last:border-0 hover:bg-muted focus-visible:outline-ring",
                  item.read ? "font-medium" : "bg-success/40 font-semibold")}>
                {item.message}
                <span className="mt-1 flex flex-wrap items-center justify-between gap-x-3 text-xs font-normal text-muted-foreground">
                  <time dateTime={item.createdAt}>{dateFormat.format(new Date(item.createdAt))}</time>
                  <span className={item.read ? undefined : "font-semibold text-foreground"}>{item.read ? "Read" : "Unread"}</span>
                </span>
              </Link>
            </Popover.Close>
          ))}
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  );
}
