"use client";

import {
  approveApplicationAction,
  type ApproveApplicationState,
} from "../_actions/approve-application";

import { ApplicationDecisionForm } from "./application-decision-form";

/**
 * The state of the form before anything was sent.
 *
 * It lives here rather than in the Server Action module: every runtime export
 * of a "use server" file reaches the browser as a server reference, so a plain
 * object exported from there would arrive as a reference proxy instead of the
 * state itself.
 */
const INITIAL_STATE: ApproveApplicationState = {
  error: null,
  conflict: null,
};

/** One focus treatment for both steps of the confirmation. */
const FOCUS =
  "focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring";

/** The primary command of this decision, once it is deliberate. */
const PRIMARY = `inline-flex items-center justify-center rounded-full bg-primary px-4 py-2 text-sm font-semibold text-primary-foreground transition-colors hover:bg-primary/90 disabled:cursor-wait disabled:opacity-60 ${FOCUS}`;

/** Leaving the confirmation changes nothing. */
const SECONDARY = `inline-flex items-center justify-center rounded-full border border-border bg-card px-4 py-2 text-sm font-semibold text-foreground transition-colors hover:border-border hover:text-foreground disabled:cursor-wait disabled:opacity-60 ${FOCUS}`;

export function ApproveApplicationForm({
  applicationId,
  decisionVersion,
}: {
  applicationId: string;
  decisionVersion: number;
}) {
  return (
    <ApplicationDecisionForm
      applicationId={applicationId}
      decisionVersion={decisionVersion}
      action={approveApplicationAction}
      initialState={INITIAL_STATE}
      triggerLabel="Approve application"
      confirmLabel="Confirm approval"
      pendingLabel="Approving…"
      consequenceId="approve-application-consequence"
      consequence="This records the Admin decision to approve the application. Gymtrack then provisions the gym and its protected Owner. The Owner will still need to set a password before signing in."
      panelClassName="space-y-3 rounded-xl border border-success-border/80 bg-success/30 p-4"
      headingClassName="text-sm font-semibold text-success-foreground"
      primaryClassName={PRIMARY}
      secondaryClassName={SECONDARY}
    />
  );
}
