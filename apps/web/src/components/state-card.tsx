import type { ReactNode } from "react";

import { ActionList, LogoutForm } from "@/components/actions";
import { StatusPill, TONE_SURFACE_CLASS } from "@/components/status";
import type { StateCard } from "@/lib/ui/presentation";

/**
 * A whole-screen state, rendered the same way everywhere.
 *
 * `headingLevel` keeps the document outline correct: a state that *is* the page
 * (the dashboard outage, `/no-access`) is the `h1`; a state nested inside a page
 * that already has an `h1` (`/start`, `/invite`) is an `h2`.
 *
 * The status pill is text, not a coloured dot, so the state is never conveyed by
 * colour alone.
 */

export function StateCardView({
  state,
  headingLevel = 2,
  headingId,
  live = false,
  children,
}: {
  state: StateCard;
  headingLevel?: 1 | 2;
  headingId?: string;
  /** Wrap in a polite live region, for states a client component swaps in. */
  live?: boolean;
  children?: ReactNode;
}) {
  const Heading = headingLevel === 1 ? "h1" : "h2";
  const card = (
    <section
      aria-labelledby={headingId}
      className={`rounded-2xl border p-5 sm:p-6 ${TONE_SURFACE_CLASS[state.tone]}`}
    >
      <StatusPill label={state.status} tone={state.tone} />
      <Heading
        className="mt-4 text-xl font-semibold tracking-tight sm:text-2xl"
        id={headingId}
      >
        {state.title}
      </Heading>
      <p className="mt-3 leading-relaxed text-foreground/80">{state.description}</p>
      {state.steps?.length ? (
        <ol className="mt-4 list-decimal space-y-2 pl-5 text-sm leading-relaxed text-foreground/80">
          {state.steps.map((step) => (
            <li key={step}>{step}</li>
          ))}
        </ol>
      ) : null}
      {children}
      <ActionList
        actions={state.actions}
        trailing={
          state.logout ? (
            <LogoutForm emphasis={state.logout} key="logout" />
          ) : undefined
        }
      />
    </section>
  );
  return live ? (
    <div aria-live="polite" role="status">
      {card}
    </div>
  ) : (
    card
  );
}