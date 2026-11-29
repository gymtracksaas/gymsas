"use client";

import { useState } from "react";
import { Button } from "@/components/ui/button";
import { reminderHref, reminderText, type ReminderKind } from "./reminder";

export function ReminderButtons({ phone, name, date, kind }: {
  phone: string | null;
  name: string;
  date: string;
  kind: ReminderKind;
}) {
  const [copyState, setCopyState] = useState<"idle" | "copied" | "failed">("idle");
  const text = reminderText(name, date, kind);
  const href = reminderHref(phone, name, date, kind);
  if (!href) return null;
  async function copy() {
    try {
      await navigator.clipboard.writeText(text);
      setCopyState("copied");
    } catch {
      setCopyState("failed");
    }
  }
  return (
    <div className="flex min-w-0 flex-col items-start gap-1.5">
      <div className="flex min-w-0 flex-wrap items-center gap-2">
        <Button asChild variant="outline" className="h-9 px-3 text-sm max-sm:h-11">
          <a href={href} rel="noreferrer" target="_blank">Rappel WhatsApp</a>
        </Button>
        <Button type="button" variant="outline" className="h-9 px-3 text-sm max-sm:h-11" onClick={copy}>
          Copier le message
        </Button>
      </div>
      <p aria-live="polite" className="text-xs text-muted-foreground">
        {copyState === "copied" ? "Message copié." : copyState === "failed" ? "Copie impossible." : ""}
      </p>
    </div>
  );
}
