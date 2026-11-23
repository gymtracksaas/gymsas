import type { ReactNode } from "react";
import { ThemeSwitch } from "@/components/theme-switch";

/**
 * Shared chrome for every non-dashboard Gymtrack screen.
 *
 * This is an application shell, not a landing page: one `h1`, one lead
 * paragraph, a single readable column, and no decorative sections. The centred
 * column is capped rather than stretched so the same markup reads correctly at
 * 375px, at a tablet width, and on a desktop display.
 *
 * Server-safe: no hooks, no browser APIs, so pages and client components can
 * both use it.
 */

export type ScreenWidth = "narrow" | "wide";

const WIDTH_CLASS: Record<ScreenWidth, string> = {
  narrow: "max-w-md",
  wide: "max-w-2xl",
};

export function AppScreen({
  eyebrow,
  title,
  lead,
  note,
  width = "narrow",
  children,
}: {
  eyebrow: string;
  /** Omitted by screens whose `h1` is the message itself. */
  title?: string;
  lead?: string;
  note?: string;
  width?: ScreenWidth;
  children: ReactNode;
}) {
  return (
    <main className="flex min-h-screen flex-col justify-center bg-background px-4 py-10 text-foreground sm:px-6 sm:py-14">
      <div className={`mx-auto w-full ${WIDTH_CLASS[width]}`}>
        <div className="flex items-center justify-between gap-4">
          <p className="text-xs font-semibold uppercase tracking-[0.2em] text-primary">
            {eyebrow}
          </p>
          <ThemeSwitch />
        </div>
        {title ? (
          <h1 className="mt-3 text-2xl font-semibold tracking-tight sm:text-3xl">{title}</h1>
        ) : null}
        {lead ? <p className="mt-3 leading-relaxed text-foreground/80">{lead}</p> : null}
        {note ? (
          <p className="mt-2 text-sm leading-relaxed text-muted-foreground">{note}</p>
        ) : null}
        <div className={title ? "mt-8" : "mt-6"}>{children}</div>
      </div>
    </main>
  );
}
