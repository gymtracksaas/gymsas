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
  lang,
  width = "narrow",
  embedded = false,
  children,
}: {
  eyebrow: string;
  /** Omitted by screens whose `h1` is the message itself. */
  title?: string;
  lead?: string;
  note?: string;
  lang?: string;
  width?: ScreenWidth;
  embedded?: boolean;
  children: ReactNode;
}) {
  const Root = embedded ? "section" : "main";
  const Heading = embedded ? "h2" : "h1";
  return (
    <Root lang={lang} className={embedded ? "rounded-2xl border border-border bg-card p-5" : "flex min-h-screen flex-col justify-center bg-sidebar in-data-workspace-sheet:min-h-[70dvh] in-data-workspace-sheet:bg-transparent in-[[role=dialog]]:min-h-0 in-[[role=dialog]]:bg-transparent px-4 py-10 text-foreground in-[[role=dialog]]:p-0 sm:px-6 sm:py-14 sm:in-[[role=dialog]]:p-0"}>
      <div className={`mx-auto w-full ${WIDTH_CLASS[width]}`}>
        <div className="flex items-center justify-between gap-4 in-data-workspace-sheet:hidden in-[[role=dialog]]:hidden">
          <p className="flex items-center gap-2.5 text-sm font-medium text-muted-foreground">
            <span aria-hidden="true" className="flex size-7 shrink-0 items-center justify-center rounded-lg bg-primary text-sm font-bold text-primary-foreground">G</span>
            {eyebrow}
          </p>
          {!embedded && <ThemeSwitch />}
        </div>
        {title ? (
          <Heading className="mt-8 text-3xl font-semibold tracking-[-0.035em] in-[[role=dialog]]:mt-0 in-[[role=dialog]]:pr-10 in-[[role=dialog]]:text-xl sm:text-4xl sm:in-[[role=dialog]]:text-xl">{title}</Heading>
        ) : null}
        {lead ? <p className="mt-3 leading-relaxed text-foreground/80">{lead}</p> : null}
        {note ? (
          <p className="mt-2 text-sm leading-relaxed text-muted-foreground">{note}</p>
        ) : null}
        <div className={title ? "mt-8" : "mt-6"}>{children}</div>
      </div>
    </Root>
  );
}
