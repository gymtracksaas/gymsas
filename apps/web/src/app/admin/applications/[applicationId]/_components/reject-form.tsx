"use client";

import { DESTRUCTIVE_ACTION_CLASS, SECONDARY_ACTION_CLASS } from "@/components/actions";
import {
  rejectApplicationAction,
  type RejectApplicationState,
} from "../_actions/reject-application";

import { ApplicationDecisionForm } from "./application-decision-form";

/**
 * The state of the form before anything was sent.
 *
 * It lives here rather than in the Server Action module: every runtime export
 * of a "use server" file reaches the browser as a server reference, so a plain
 * object exported from there would arrive as a reference proxy instead of the
 * state itself.
 */
const INITIAL_STATE: RejectApplicationState = {
  error: null,
  conflict: false,
};

export function RejectApplicationForm({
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
      action={rejectApplicationAction}
      initialState={INITIAL_STATE}
      triggerLabel="Reject application"
      confirmLabel="Confirm rejection"
      pendingLabel="Rejecting…"
      consequenceId="reject-application-consequence"
      consequence="This application is marked as rejected. It stays in the queue with its decision state and audit trail."
      panelClassName="space-y-3 rounded-xl border border-danger-border/80 bg-danger/30 p-4"
      headingClassName="text-sm font-semibold text-danger-foreground"
      primaryClassName={DESTRUCTIVE_ACTION_CLASS}
      secondaryClassName={SECONDARY_ACTION_CLASS}
      conflictNotice=" The stored decision was reloaded; confirm again to reject with the current version."
    />
  );
}
