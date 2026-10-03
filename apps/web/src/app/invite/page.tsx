import type { Metadata } from "next";

import { AppScreen } from "@/components/app-screen";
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
    <AppScreen
      eyebrow={APP_EYEBROW}
      lead="Check who invited you and what you are being invited into, then accept to join their Gymtrack organization."
      title="Organization invitation"
      width="wide"
    >
      <InviteReceiver />
    </AppScreen>
  );
}