"use client";

import { useActionState } from "react";
import { reissueCredentialAction, type ReissueCredentialState } from "../_actions/reissue-credential";

const INITIAL_STATE: ReissueCredentialState = { error: null, completed: false };

export function ReissueCredentialForm({ applicationId }: { applicationId: string }) {
  const [state, formAction, pending] = useActionState(reissueCredentialAction, INITIAL_STATE);
  return (
    <form action={formAction} className="space-y-3">
      <input name="id" type="hidden" value={applicationId} />
      {state.error ? <p className="text-sm text-rose-200" role="alert">{state.error}</p> : null}
      {state.completed ? <p className="text-sm text-emerald-200" role="status">A new credential attempt was recorded. Review the delivery state above before asking the Owner to sign in. The password itself is never shown here.</p> : null}
      <button className="rounded-lg border border-amber-700 px-4 py-2 font-semibold text-amber-100 disabled:opacity-60" disabled={pending} type="submit">
        {pending ? "Reissuing…" : "Issue a new temporary credential"}
      </button>
    </form>
  );
}
