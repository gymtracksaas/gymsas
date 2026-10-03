import type { Metadata } from "next";

import InviteReceiver from "./invite-receiver";

export const metadata: Metadata = {
  title: "Invitation",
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
    <main className="flex min-h-screen items-center justify-center bg-slate-950 px-6 text-white">
      <div className="w-full max-w-xl">
        <p className="mb-4 text-sm font-semibold uppercase tracking-widest text-emerald-400">
          Gymtrack Space
        </p>
        <h1 className="text-3xl font-semibold tracking-tight">Organization invitation</h1>
        <InviteReceiver />
      </div>
    </main>
  );
}
