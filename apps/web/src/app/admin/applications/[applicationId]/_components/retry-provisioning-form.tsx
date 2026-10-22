"use client";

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
          className="rounded-lg border border-rose-800 bg-rose-950/60 px-3 py-2 text-sm text-rose-200"
        >
          {state.error}
        </p>
      ) : null}

      <button
        className="rounded-lg border border-slate-600 px-4 py-2 font-semibold text-white transition hover:border-slate-400 disabled:cursor-wait disabled:opacity-60"
        disabled={pending}
        type="submit"
      >
        {pending ? "Retrying provisioning…" : "Retry provisioning"}
      </button>
    </form>
  );
}
