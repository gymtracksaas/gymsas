import type { ReactNode } from "react";

import { SessionExpiryGuard } from "@/components/session-expiry-guard";
import { SaveFeedback } from "./_components/form-outcome";
import { DashboardShellProvider } from "./_components/dashboard-shell";

/**
 * Persistent dashboard shell boundary.
 *
 * This layout owns the real sidebar and its client state so route-level
 * loading boundaries replace only the right-hand content. It performs no
 * authorization or organization selection: each successful page registers its
 * own verified projection, and the shell fails closed when that projection is
 * absent or does not match the committed selection.
 */
export const dynamic = "force-dynamic";

export default function DashboardLayout({ children, formDialog }: { children: ReactNode; formDialog: ReactNode }) {
  return (
    <SessionExpiryGuard>
      <DashboardShellProvider><SaveFeedback>{children}{formDialog}</SaveFeedback></DashboardShellProvider>
    </SessionExpiryGuard>
  );
}
