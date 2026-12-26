"use client";

import { Copy, MessageCircle } from "lucide-react";
import { useState } from "react";
import { Button } from "@/components/ui/button";
import { reminderHref, reminderText, type ReminderKind } from "./reminder";

export function ReminderButtons({ phone, name, date, kind, compact = false }: {
  phone: string | null;
  name: string;
  date: string;
  kind: ReminderKind;
  compact?: boolean;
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
      <div className="flex min-w-0 flex-wrap items-center gap-2 sm:flex-nowrap">
        <Button asChild variant="outline" className="h-9 px-3 text-sm max-sm:h-11">
          <a href={href} rel="noreferrer" target="_blank" title="Rappel WhatsApp">
            {compact ? <MessageCircle aria-hidden="true" className="size-4 max-sm:hidden xl:hidden" /> : null}
            <span className={compact ? "sm:max-xl:sr-only" : undefined}>Rappel WhatsApp</span>
          </a>
        </Button>
        <Button type="button" title="Copier le message" variant="ghost" className="h-9 text-sm max-sm:h-11 max-sm:px-3 sm:size-9 sm:p-0" onClick={copy}>
          <Copy aria-hidden="true" className="size-4" />
          <span className="sm:sr-only">Copier le message</span>
        </Button>
      </div>
      <p aria-live="polite" className="text-xs empty:sr-only text-muted-foreground">
        {copyState === "copied" ? "Message copié." : copyState === "failed" ? "Copie impossible." : ""}
      </p>
    </div>
  );
}
