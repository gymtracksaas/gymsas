import type { ReactNode } from "react";

import type { StatusTone } from "@/lib/ui/presentation";

/**
 * Status and message primitives.
 *
 * Two accessibility rules are enforced here rather than remembered per screen:
 *
 *  1. **Never colour alone.** `StatusPill` always renders its text; the tone only
 *     chooses a palette, and every tone in `TONE_CLASS` keeps its text at a
 *     contrast-safe shade against its own background.
 *  2. **Announce what changed.** `StatusMessage` uses `role="alert"` for a
 *     problem the visitor must act on and `role="status"` for an outcome they are
 *     waiting to hear, so a screen-reader user hears an inline failure or a
 *     confirmation without moving focus.
 */

export const TONE_PILL_CLASS: Record<StatusTone, string> = {
  neutral: "border-slate-700 bg-slate-800 text-slate-200",
  info: "border-emerald-800 bg-emerald-950 text-emerald-200",
  positive: "border-emerald-800 bg-emerald-950 text-emerald-200",
  caution: "border-amber-800 bg-amber-950 text-amber-200",
  critical: "border-rose-800 bg-rose-950 text-rose-200",
};

export const TONE_SURFACE_CLASS: Record<StatusTone, string> = {
  neutral: "border-slate-800 bg-slate-900",
  info: "border-emerald-900 bg-slate-900",
  positive: "border-emerald-900 bg-slate-900",
  caution: "border-amber-900 bg-slate-900",
  critical: "border-rose-900 bg-slate-900",
};

export const TONE_TEXT_CLASS: Record<StatusTone, string> = {
  neutral: "text-slate-400",
  info: "text-emerald-300",
  positive: "text-emerald-300",
  caution: "text-amber-300",
  critical: "text-rose-300",
};

const ALERT_TONES: readonly StatusTone[] = ["critical", "caution"];

/**
 * A status chip. The label is the meaning; the tone is decoration.
 */
export function StatusPill({ tone, label }: { tone: StatusTone; label: string }) {
  return (
    <span
      className={`inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-xs font-semibold uppercase tracking-wide ${TONE_PILL_CLASS[tone]}`}
    >
      {label}
    </span>
  );
}

/**
 * An inline message. `label` is rendered before the text so the kind of message is
 * readable without relying on the palette.
 */
export function StatusMessage({
  tone,
  label,
  children,
  id,
}: {
  tone: StatusTone;
  label: string;
  children: ReactNode;
  id?: string;
}) {
  const role = ALERT_TONES.includes(tone) ? "alert" : "status";
  return (
    <p
      id={id}
      role={role}
      className={`rounded-lg border px-3 py-2.5 text-sm leading-relaxed ${TONE_PILL_CLASS[tone]}`}
    >
      <span className="font-semibold">{label}: </span>
      {children}
    </p>
  );
}

/** Muted supporting sentence under a section heading. */
export function SectionNote({ children }: { children: ReactNode }) {
  return <p className="mt-2 text-sm leading-relaxed text-slate-400">{children}</p>;
}