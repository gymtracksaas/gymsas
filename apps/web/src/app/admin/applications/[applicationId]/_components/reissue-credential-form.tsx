"use client";

import { Button } from "@/components/ui/button";
import { useActionState } from "react";
import { WARNING_ACTION_CLASS } from "@/components/actions";
import { reissueCredentialAction, type ReissueCredentialState } from "../_actions/reissue-credential";

const INITIAL_STATE: ReissueCredentialState = { error: null, completed: false };

/** Recovery of the Owner credential delivery is the only command in this card. */
const PRIMARY = WARNING_ACTION_CLASS;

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
      <Button variant="unstyled" className={PRIMARY} disabled={pending} type="submit">
        {pending ? "Reissuing…" : "Issue a new temporary credential"}
      </Button>
    </form>
  );
}
