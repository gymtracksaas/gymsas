"use client";

import { useActionState } from "react";
import { reissueCredentialAction, type ReissueCredentialState } from "../_actions/reissue-credential";

const INITIAL_STATE: ReissueCredentialState = { error: null, completed: false };

/** One focus treatment for the recovery command. */
const FOCUS =
  "focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-emerald-400";

/** Recovery of the Owner credential delivery is the only command in this card. */
const PRIMARY = `inline-flex items-center justify-center rounded-lg bg-amber-400 px-4 py-2 text-sm font-semibold text-black transition-colors hover:bg-amber-300 disabled:cursor-wait disabled:opacity-60 ${FOCUS}`;

export function ReissueCredentialForm({ applicationId }: { applicationId: string }) {
  const [state, formAction, pending] = useActionState(reissueCredentialAction, INITIAL_STATE);
  return (
    <form action={formAction} className="space-y-3">
      <input name="id" type="hidden" value={applicationId} />
      {state.error ? (
        <p
          className="rounded-xl border border-danger-border bg-danger/40 px-4 py-3 text-sm leading-relaxed text-danger-foreground"
          role="alert"
        >
          {state.error}
        </p>
      ) : null}
      {state.completed ? (
        <p
          className="rounded-xl border border-success-border/80 bg-success/30 px-4 py-3 text-sm leading-relaxed text-success-foreground"
          role="status"
        >
          A new credential attempt was recorded. Review the delivery state above before asking the
          Owner to sign in. The password itself is never shown here.
        </p>
      ) : null}
      <button className={PRIMARY} disabled={pending} type="submit">
        {pending ? "Reissuing…" : "Issue a new temporary credential"}
      </button>
    </form>
  );
}
