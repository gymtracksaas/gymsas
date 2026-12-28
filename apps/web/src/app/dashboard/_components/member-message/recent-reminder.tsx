"use client";

import { useEffect, useState } from "react";
import { cn } from "@/lib/utils";
import { LAST_REMINDER_PATH, parseLastReminderOutcome, type LastReminderOutcome, type LastReminderRequest } from "./last-reminder";

async function readLastReminder(request: LastReminderRequest, signal: AbortSignal): Promise<LastReminderOutcome> {
  try {
    const response = await fetch(LAST_REMINDER_PATH, {
      method: "POST",
      cache: "no-store",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(request),
      signal,
    });
    if (!response.ok) return { result: "unavailable" };
    const answer: unknown = await response.json();
    return parseLastReminderOutcome(answer);
  } catch {
    return { result: "unavailable" };
  }
}

export function RecentReminder({ kind, memberId, organizationId, siteId }: LastReminderRequest) {
  const subject = `${organizationId}:${memberId}:${kind}`;
  const [read, setRead] = useState<{ subject: string; outcome: LastReminderOutcome } | null>(null);

  useEffect(() => {
    const controller = new AbortController();
    void readLastReminder({ organizationId, memberId, siteId, kind }, controller.signal).then((outcome) => {
      if (!controller.signal.aborted) setRead({ subject, outcome });
    });
    return () => controller.abort();
  }, [kind, memberId, organizationId, siteId, subject]);

  const outcome = read?.subject === subject ? read.outcome : null;
  const warning = outcome?.result === "ready" ? outcome.warning : null;
  return (
    <p
      className={cn("text-sm wrap-anywhere empty:sr-only", warning
        ? "rounded-lg border border-warning-border bg-warning/50 px-4 py-3 text-warning-foreground"
        : "text-muted-foreground")}
      role="status"
    >
      {outcome?.result === "unavailable" ? "Nous n’avons pas pu vérifier les rappels récents." : warning}
    </p>
  );
}
