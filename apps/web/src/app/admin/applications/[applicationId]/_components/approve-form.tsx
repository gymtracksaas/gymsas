"use client";

import { Button } from "@/components/ui/button";
import { useActionState, useEffect, useRef, useState } from "react";

import {
  approveApplicationAction,
  type ApproveApplicationState,
} from "../_actions/approve-application";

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
const PRIMARY = `inline-flex items-center justify-center rounded-lg bg-primary px-4 py-2 text-sm font-semibold text-primary-foreground transition-colors hover:bg-primary/90 disabled:cursor-wait disabled:opacity-60 ${FOCUS}`;

/** Leaving the confirmation changes nothing. */
const SECONDARY = `inline-flex items-center justify-center rounded-lg border border-border bg-card px-4 py-2 text-sm font-semibold text-foreground transition-colors hover:border-border hover:text-foreground disabled:cursor-wait disabled:opacity-60 ${FOCUS}`;

/**
 * Approve one Book a Demo application (GYM-78).
 *
 * A Client Component only because it consumes `useActionState` and owns the
 * confirmation step.
 *
 * The decision is deliberately two steps: the first click reveals the
 * confirmation in place, so the approve control only exists after a
 * deliberate click, and the confirmation names the consequence before the
 * decision is made. Cancelling returns focus to the trigger that opened the
 * prompt.
 *
 * The expected decision version travels with the form, so the API can refuse a
 * stale decision instead of overwriting another Admin's decision. A conflict
 * closes the confirmation again: the stored state has been re-read, and the
 * Admin has to confirm again before anything is sent.
 */
export function ApproveApplicationForm({
  applicationId,
  decisionVersion,
}: {
  applicationId: string;
  decisionVersion: number;
}) {
  const [state, formAction, pending] = useActionState(
    approveApplicationAction,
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
  // the next approval needs a new, explicit confirmation. The adjustment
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
        </p>
      ) : null}

      {confirming ? (
        <div
          role="group"
          aria-label="Confirm approval"
          className="space-y-3 rounded-xl border border-success-border/80 bg-success/30 p-4"
        >
          <p className="text-sm font-semibold text-success-foreground">Confirm approval</p>
          <p className="text-sm leading-relaxed text-foreground" id="approve-application-consequence">
            This records the Admin decision to approve the application. Gymtrack then provisions
            the gym and its protected Owner. The Owner will still need to set a password before
            signing in.
          </p>
          <div className="flex flex-wrap items-center gap-2">
            <Button variant="unstyled"
              aria-describedby="approve-application-consequence"
              className={PRIMARY}
              disabled={pending}
              ref={confirmRef}
              type="submit"
            >
              {pending ? "Approving…" : "Confirm approval"}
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
          Approve application
        </Button>
      )}
    </form>
  );
}
