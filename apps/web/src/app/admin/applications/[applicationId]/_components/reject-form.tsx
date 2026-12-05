"use client";

import { Button } from "@/components/ui/button";
import { useActionState, useEffect, useRef, useState } from "react";

import { DESTRUCTIVE_ACTION_CLASS, SECONDARY_ACTION_CLASS } from "@/components/actions";
import {
  rejectApplicationAction,
  type RejectApplicationState,
} from "../_actions/reject-application";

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

/** One focus treatment for both steps of the confirmation. */
/** The destructive command, once it is deliberate. */
const PRIMARY = DESTRUCTIVE_ACTION_CLASS;

/** Leaving the confirmation changes nothing. */
const SECONDARY = SECONDARY_ACTION_CLASS;

/**
 * Reject one Book a Demo application (GYM-77).
 *
 * A Client Component only because it consumes `useActionState` and owns the
 * confirmation step.
 *
 * The decision is deliberately two steps: the first click reveals the
 * confirmation in place, so the reject control only exists after a deliberate
 * click, and the confirmation names the consequence before the decision is
 * made. Cancelling returns focus to the trigger that opened the prompt.
 *
 * The expected decision version travels with the form, so the API can refuse a
 * stale decision instead of overwriting another Admin's decision. A conflict
 * closes the confirmation again: the stored state has been re-read, and the
 * Admin has to confirm again before anything is sent.
 */
export function RejectApplicationForm({
  applicationId,
  decisionVersion,
}: {
  applicationId: string;
  decisionVersion: number;
}) {
  const [state, formAction, pending] = useActionState(
    rejectApplicationAction,
    INITIAL_STATE,
  );
  const [confirming, setConfirming] = useState(false);
  const confirmRef = useRef<HTMLButtonElement | null>(null);
  const triggerRef = useRef<HTMLButtonElement | null>(null);
  const restoreFocusRef = useRef(false);

  useEffect(() => {
    if (confirming) {
      confirmRef.current?.focus();
      return;
    }
    if (!restoreFocusRef.current) return;
    restoreFocusRef.current = false;
    triggerRef.current?.focus();
  }, [confirming]);

  // A conflict means the stored decision moved on. The confirmation closes, so
  // the next rejection needs a new, explicit confirmation. The adjustment
  // happens while rendering (React's "adjust state when a prop changes"
  // pattern) instead of in an effect, so the panel never stays open behind a
  // conflict message.
  const [lastState, setLastState] = useState(state);
  if (state !== lastState) {
    setLastState(state);
    if (state.conflict) setConfirming(false);
  }

  return (
    <form action={formAction} className="space-y-3">
      <input name="id" type="hidden" value={applicationId} />
      <input name="decisionVersion" type="hidden" value={decisionVersion} />

      {state.error ? (
        <p
          role="alert"
          className="rounded-xl border border-danger-border bg-danger/40 px-4 py-3 text-sm leading-relaxed text-danger-foreground"
        >
          {state.error}
          {state.conflict
            ? " The stored decision was reloaded; confirm again to reject with the current version."
            : null}
        </p>
      ) : null}

      {confirming ? (
        <div
          role="group"
          aria-label="Confirm rejection"
          className="space-y-3 rounded-xl border border-danger-border/80 bg-danger/30 p-4"
        >
          <p className="text-sm font-semibold text-danger-foreground">Confirm rejection</p>
          <p className="text-sm leading-relaxed text-foreground" id="reject-application-consequence">
            This application is marked as rejected. It stays in the queue with its decision state and
            audit trail.
          </p>
          <div className="flex flex-wrap items-center gap-2">
            <Button variant="unstyled"
              aria-describedby="reject-application-consequence"
              className={PRIMARY}
              disabled={pending}
              ref={confirmRef}
              type="submit"
            >
              {pending ? "Rejecting…" : "Confirm rejection"}
            </Button>
            <Button variant="unstyled"
              className={SECONDARY}
              disabled={pending}
              onClick={() => {
                restoreFocusRef.current = true;
                setConfirming(false);
              }}
              type="button"
            >
              Cancel
            </Button>
          </div>
        </div>
      ) : (
        <Button variant="unstyled"
          className={PRIMARY}
          disabled={pending}
          onClick={() => setConfirming(true)}
          ref={triggerRef}
          type="button"
        >
          Reject application
        </Button>
      )}
    </form>
  );
}
