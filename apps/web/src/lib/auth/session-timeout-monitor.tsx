"use client";

import { useEffect, useState } from "react";
import { reauthenticationUrl } from "./session-return.ts";

type Status = { active: boolean; idleMs?: number; absoluteMs?: number };

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

export function SessionTimeoutMonitor() {
  const [status, setStatus] = useState<Status | null>(null);
  const [warning, setWarning] = useState(false);

  useEffect(() => {
    let disposed = false;
    let timer: number | undefined;
    let lastSent = 0;
    const refresh = async () => {
      const response = await fetch("/auth/session", { cache: "no-store" }).catch(() => null);
      if (!disposed && response?.status === 401) {
        window.location.replace(reauthenticationUrl());
        return;
      }
      let next: Status = { active: false };
      if (response?.ok) {
        const value: unknown = await response.json().catch(() => null);
        if (isRecord(value)) {
          const status = value;
          if (status.active === true && typeof status.idleMs === "number" && typeof status.absoluteMs === "number") {
            next = { active: true, idleMs: status.idleMs, absoluteMs: status.absoluteMs };
          }
        }
      }
      if (disposed) return;
      setStatus(next);
      setWarning(next.active && Math.min(next.idleMs ?? Infinity, next.absoluteMs ?? Infinity) <= 5 * 60 * 1000);
      window.clearTimeout(timer);
      const remaining = Math.min(next.idleMs ?? 60000, next.absoluteMs ?? 60000);
      const delay = remaining > 300_000 ? remaining - 300_000 : remaining;
      timer = window.setTimeout(refresh, Math.max(1000, delay));
    };
    const activity = async () => {
      if (Date.now() - lastSent < 10000 || document.hidden) return;
      lastSent = Date.now();
      const response = await fetch("/auth/session", { method: "POST", cache: "no-store", headers: { "content-type": "application/json" }, body: "{}" }).catch(() => null);
      if (!disposed && response?.status === 401) window.location.replace(reauthenticationUrl());
      if (response?.ok) await refresh();
    };
    void refresh();
    const events = ["pointerdown", "keydown", "touchstart", "input"] as const;
    for (const event of events) document.addEventListener(event, activity, { passive: true });
    return () => {
      disposed = true;
      window.clearTimeout(timer);
      for (const event of events) document.removeEventListener(event, activity);
    };
  }, []);

  if (!warning || !status?.active) return null;
  return <div className="fixed inset-x-3 bottom-3 z-[100] mx-auto flex max-w-xl items-center justify-between gap-4 rounded-xl border border-border bg-card p-4 text-sm shadow-xl" role="status">
    <span>{(status.absoluteMs ?? Infinity) <= 5 * 60 * 1000 ? "Your session is ending. Sign in again to continue." : "Your session will expire soon."}</span>
    {(status.absoluteMs ?? Infinity) <= 5 * 60 * 1000 ? <a className="rounded-lg bg-primary px-3 py-2 font-semibold text-primary-foreground" href={reauthenticationUrl()}>Sign in again</a> : <button className="rounded-lg bg-primary px-3 py-2 font-semibold text-primary-foreground" onClick={() => document.dispatchEvent(new Event("pointerdown"))} type="button">Stay signed in</button>}
  </div>;
}
