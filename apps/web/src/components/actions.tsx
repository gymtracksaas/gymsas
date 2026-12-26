import type { ReactNode } from "react";
import Link from "next/link";

import type { ActionCopy, ActionEmphasis } from "@/lib/ui/presentation";

const FOCUS_RING =
  "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background";

const BUTTON_BASE =
  "inline-flex items-center min-h-11 justify-center rounded-full px-5 py-2.5 text-center text-sm font-medium no-underline transition-[color,background-color,border-color,transform] duration-150 ease-out active:scale-[0.98] disabled:cursor-wait disabled:opacity-60";

const PRIMARY_SURFACE = "bg-primary text-primary-foreground hover:bg-primary/85";
const SECONDARY_SURFACE =
  "border border-border bg-background text-foreground hover:border-foreground/25 hover:bg-muted";

export const PRIMARY_ACTION_CLASS = `${BUTTON_BASE} w-full ${PRIMARY_SURFACE} sm:w-auto ${FOCUS_RING}`;

export const SECONDARY_ACTION_CLASS = `${BUTTON_BASE} w-full ${SECONDARY_SURFACE} sm:w-auto ${FOCUS_RING}`;

const DESTRUCTIVE_SURFACE = "bg-danger-foreground text-danger hover:bg-danger-foreground/90";
const WARNING_SURFACE = "bg-warning-foreground text-warning hover:bg-warning-foreground/90";

export const DESTRUCTIVE_ACTION_CLASS = `${BUTTON_BASE} w-full ${DESTRUCTIVE_SURFACE} ${FOCUS_RING} sm:w-auto`;

export const WARNING_ACTION_CLASS = `${BUTTON_BASE} w-full ${WARNING_SURFACE} ${FOCUS_RING} sm:w-auto`;

export const FORM_SUBMIT_CLASS = `${BUTTON_BASE} w-full ${PRIMARY_SURFACE} ${FOCUS_RING}`;

export const TEXT_LINK_CLASS = `inline-flex min-h-11 items-center justify-center rounded-md text-sm font-semibold text-primary underline underline-offset-4 ${FOCUS_RING}`;

export function actionClass(emphasis: ActionEmphasis): string {
  return emphasis === "primary" ? PRIMARY_ACTION_CLASS : SECONDARY_ACTION_CLASS;
}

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
    <Link className={`${actionClass(emphasis)} ${className ?? ""}`} href={href} scroll={scroll} prefetch={false}>
      {children}
    </Link>
  );
}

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

export function LogoutForm({
  emphasis = "secondary",
  label = "Se déconnecter",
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