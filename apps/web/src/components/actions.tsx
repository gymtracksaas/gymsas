import type { ReactNode } from "react";
import Link from "next/link";

import type { ActionCopy, ActionEmphasis } from "@/lib/ui/presentation";

/**
 * Actions and sign-out.
 *
 * Two rules are encoded here:
 *
 *  - navigation is a link, in-place action is a button. Sign-out is a button
 *    inside a POST form because it changes state; nothing here pretends it is a
 *    link.
 *  - every interactive element carries a visible focus ring. `focus-visible`
 *    keeps it for keyboard users without ringing the mouse.
 *
 * Server-safe (no hooks), so a server page and a client form can both use it.
 */

const FOCUS_RING =
  "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background";

const BUTTON_BASE =
  "inline-flex items-center justify-center rounded-lg px-4 py-2.5 text-center font-semibold no-underline transition disabled:cursor-wait disabled:opacity-60";

const PRIMARY_SURFACE = "bg-primary text-primary-foreground hover:bg-primary";
const SECONDARY_SURFACE =
  "border border-border text-foreground hover:border-border hover:bg-muted";

/**
 * Card and page actions: full width on a narrow viewport, so a 375px screen never
 * gets a cramped row, intrinsic width from the `sm` breakpoint up.
 */
export const PRIMARY_ACTION_CLASS = `${BUTTON_BASE} w-full ${PRIMARY_SURFACE} sm:w-auto ${FOCUS_RING}`;

export const SECONDARY_ACTION_CLASS = `${BUTTON_BASE} w-full ${SECONDARY_SURFACE} sm:w-auto ${FOCUS_RING}`;

const DESTRUCTIVE_SURFACE = "bg-danger-foreground text-danger hover:bg-danger-foreground/90";
const WARNING_SURFACE = "bg-warning-foreground text-warning hover:bg-warning-foreground/90";

/** A confirmed, access-changing or irreversible command. */
export const DESTRUCTIVE_ACTION_CLASS = `${BUTTON_BASE} w-full ${DESTRUCTIVE_SURFACE} ${FOCUS_RING} sm:w-auto`;

/** A deliberate recovery or reissue command that needs attention, not alarm. */
export const WARNING_ACTION_CLASS = `${BUTTON_BASE} w-full ${WARNING_SURFACE} ${FOCUS_RING} sm:w-auto`;

/**
 * A form's submit button. Stays full width at every width, so it lines up with
 * the inputs above it, which is what a form is expected to look like.
 */
export const FORM_SUBMIT_CLASS = `${BUTTON_BASE} w-full ${PRIMARY_SURFACE} ${FOCUS_RING}`;

export function actionClass(emphasis: ActionEmphasis): string {
  return emphasis === "primary" ? PRIMARY_ACTION_CLASS : SECONDARY_ACTION_CLASS;
}

/**
 * Actions stack full width on a narrow screen and sit side by side from the `sm`
 * breakpoint up.
 */
export function ActionRow({ children }: { children: ReactNode }) {
  return (
    <div className="mt-6 flex flex-col gap-3 sm:flex-row sm:flex-wrap sm:items-center">
      {children}
    </div>
  );
}

export function ActionLink({
  href,
  emphasis,
  children,
  className,
  scroll,
}: {
  href: string;
  emphasis: ActionEmphasis;
  children: ReactNode;
  className?: string;
  scroll?: boolean;
}) {
  return (
    <Link className={`${actionClass(emphasis)} ${className ?? ""}`} href={href} scroll={scroll}>
      {children}
    </Link>
  );
}

/**
 * Renders link actions in the shared wrapping layout, optionally followed by an
 * in-place control such as the sign-out button, so a state's whole action set
 * reads as one row.
 */
export function ActionList({
  actions,
  trailing,
}: {
  actions: readonly ActionCopy[];
  trailing?: ReactNode;
}) {
  if (!actions.length && !trailing) return null;
  return (
    <ActionRow>
      {actions.map((action) => (
        <ActionLink
          key={`${action.emphasis}-${action.href}`}
          href={action.href}
          emphasis={action.emphasis}
        >
          {action.label}
        </ActionLink>
      ))}
      {trailing}
    </ActionRow>
  );
}

/**
 * Sign-out. POST-only, so it cannot be triggered by a prefetch, a crawler or a
 * middle-click: the target is the existing `/logout` Route Handler.
 */
export function LogoutForm({
  emphasis = "secondary",
  label = "Log out",
  className,
}: {
  emphasis?: ActionEmphasis;
  label?: string;
  className?: string;
}) {
  return (
    <form method="POST" action="/logout">
      <button className={`${actionClass(emphasis)} ${className ?? ""}`} type="submit">
        {label}
      </button>
    </form>
  );
}