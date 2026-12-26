"use client";

import { Button } from "@/components/ui/button";
import { useActionState } from "react";

import {
  retryProvisioningAction,
  type RetryProvisioningState,
} from "../_actions/retry-provisioning";

/**
 * The state of the retry form before anything was sent.
 *
 * It lives here rather than in the Server Action module: every runtime export
 * of a "use server" file reaches the browser as a server reference, so a
 * plain object exported from there would arrive as a reference proxy instead
 * of the state itself.
 */
const INITIAL_STATE: RetryProvisioningState = {
  error: null,
  conflict: null,
};

/** One focus treatment for the recovery command. */
const FOCUS =
  "focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring";

/** A secondary recovery command: available, but never the default action. */
const SECONDARY = `inline-flex items-center justify-center rounded-full border border-border bg-card px-4 py-2 text-sm font-semibold text-foreground transition-colors hover:border-border hover:bg-muted disabled:cursor-wait disabled:opacity-60 ${FOCUS}`;

/**
 * Resume a stalled provisioning operation (GYM-78).
 *
 * It is one explicit button, never an automatic resubmit: a page refresh, a
 * replayed approve command and a timer never call it. The API rechecks the
 * authorization and the persisted progress, so a control that the server no
 * longer considers resumable only reports the recorded state.
 */
export function RetryProvisioningForm({ applicationId }: { applicationId: string }) {
  const [state, formAction, pending] = useActionState(
    retryProvisioningAction,
    INITIAL_STATE,
  );

  return (
    <form action={formAction} className="space-y-3">
      <input name="id" type="hidden" value={applicationId} />

      {state.error ? (
        <p
          role="alert"
          className="rounded-xl border border-danger-border bg-danger/40 px-4 py-3 text-sm leading-relaxed text-danger-foreground"
        >
          {state.error}
        </p>
      ) : null}

      <Button variant="unstyled" className={SECONDARY} disabled={pending} type="submit">
        {pending ? "Retrying provisioning…" : "Retry provisioning"}
      </Button>
    </form>
  );
}
