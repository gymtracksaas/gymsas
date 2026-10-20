"use client";

import { useActionState, useEffect, useRef, useState } from "react";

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
          className="rounded-lg border border-rose-800 bg-rose-950/60 px-3 py-2 text-sm text-rose-200"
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
          className="space-y-2 rounded-lg border border-rose-800 bg-rose-950/40 p-3"
        >
          <p className="text-sm font-semibold text-rose-100">Confirm rejection</p>
          <p className="text-sm text-slate-200" id="reject-application-consequence">
            This application is marked as rejected. It stays in the queue with its decision state and
            audit trail.
          </p>
          <div className="flex flex-wrap items-center gap-2">
            <button
              aria-describedby="reject-application-consequence"
              className="rounded-lg border border-rose-700 px-4 py-2 font-semibold text-rose-200 transition hover:bg-rose-950 disabled:cursor-wait disabled:opacity-60"
              disabled={pending}
              ref={confirmRef}
              type="submit"
            >
              {pending ? "Rejecting…" : "Confirm rejection"}
            </button>
            <button
              className="rounded-lg border border-slate-600 px-4 py-2 font-semibold text-white transition hover:border-slate-400 disabled:cursor-wait disabled:opacity-60"
              disabled={pending}
              onClick={() => {
                restoreFocusRef.current = true;
                setConfirming(false);
              }}
              type="button"
            >
              Cancel
            </button>
          </div>
        </div>
      ) : (
        <button
          className="rounded-lg border border-rose-700 px-4 py-2 font-semibold text-rose-200 transition hover:bg-rose-950 disabled:cursor-wait disabled:opacity-60"
          disabled={pending}
          onClick={() => setConfirming(true)}
          ref={triggerRef}
          type="button"
        >
          Reject application
        </button>
      )}
    </form>
  );
}
