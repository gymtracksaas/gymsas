import type { Metadata } from "next";
import type { ReactNode } from "react";

import { APP_EYEBROW } from "@/lib/ui/presentation";
import InviteReceiver from "./invite-receiver";

export const metadata: Metadata = {
  title: "Invitation · Gymtrack",
  description: "Accept your Gymtrack organization invitation.",
};

/**
 * Public invitation receiver — deliberately reachable while unauthenticated.
 *
 * The raw invitation token arrives in the URL fragment (`#token=…`), which
 * browsers never send to the server. This route therefore renders a static shell
 * and hands all token handling to `InviteReceiver`, a client component that
 * captures the fragment, strips it from the visible URL, and persists pending
 * state in the browser. No server component, server action, or server render
 * ever sees the token — there is no way for it to leak into HTML, a log, an
 * access-log line, or a `Referer`.
 */
export default function InvitePage() {
  return (
    <InviteFrame
      eyebrow={APP_EYEBROW}
      lead="Check who invited you and what you are being invited into, then accept to join their Gymtrack organization."
      title="Organization invitation"
    >
      <InviteReceiver />
    </InviteFrame>
  );
}

/**
 * Centred invitation frame, presentation only.
 *
 * Route-local so this screen can use the workspace's semantic dark surface
 * (`bg-background` / `text-foreground` / `text-muted-foreground`, mirroring the
 * recovery screens) without changing the shared non-dashboard shell other
 * screens still use. It keeps the same contract: one `main`, one capped column,
 * one `h1`, and the state card's `h2` below it.
 */
function InviteFrame({
  eyebrow,
  title,
  lead,
  children,
}: {
  eyebrow: string;
  title: string;
  lead: string;
  children: ReactNode;
}) {
  return (
    <main className="dark flex min-h-screen flex-col justify-center bg-background px-4 py-10 text-foreground sm:px-6 sm:py-14">
      <div className="mx-auto w-full max-w-2xl">
        <div className="flex items-center gap-3">
          <span
            aria-hidden="true"
            className="h-px w-8 shrink-0 bg-emerald-400"
          />
          <p className="text-xs font-semibold tracking-[0.2em] text-emerald-400 uppercase">
            {eyebrow}
          </p>
        </div>
        <h1 className="mt-4 text-balance text-2xl font-semibold tracking-tight sm:text-3xl">
          {title}
        </h1>
        <p className="mt-3 max-w-xl text-[15px] leading-relaxed text-muted-foreground sm:text-base">
          {lead}
        </p>
        <div className="mt-8">{children}</div>
      </div>
    </main>
  );
}
