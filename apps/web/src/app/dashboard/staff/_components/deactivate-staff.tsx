"use client";

import { useActionState, useState } from "react";

import { SECONDARY_ACTION_CLASS } from "@/components/actions";
import type { DeactivateStaffAction } from "../actions";

const DESTRUCTIVE_ACTION_CLASS =
  "inline-flex w-full items-center justify-center rounded-lg bg-rose-600 px-4 py-2.5 text-center font-semibold text-white transition hover:bg-rose-500 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-rose-300 focus-visible:ring-offset-2 focus-visible:ring-offset-background disabled:cursor-wait disabled:opacity-60 sm:w-auto";

/**
 * Two-step deactivation: the destructive submit only exists after the Owner
 * explicitly confirms, and the confirmation marker is part of the submitted
 * form so the server action refuses an unconfirmed call too.
 */
export function DeactivateStaffForm({
  action,
  organizationId,
  staffMembershipId,
}: {
  action: DeactivateStaffAction;
  organizationId: string;
  staffMembershipId: string;
}) {
  const [state, formAction, pending] = useActionState(action, { message: null });
  const [confirming, setConfirming] = useState(false);

  return (
    <form action={formAction} aria-busy={pending} className="space-y-4">
      <input name="organizationId" type="hidden" value={organizationId} />
      <input name="staffMembershipId" type="hidden" value={staffMembershipId} />
      {confirming ? (
        <>
          <p
            className="rounded-lg border border-danger-border bg-danger/50 px-4 py-3 text-sm text-danger-foreground"
            role="alert"
          >
            Deactivating revokes this account&apos;s access to this gym
            immediately, including with an access token that is still valid. The
            sign-in and any other gym membership are unchanged. Historical
            members, payments, reversals and audit records are kept. Reactivation
            is not available in this release.
          </p>
          <input name="confirm" type="hidden" value="confirmed" />
          <div className="flex flex-col gap-3 sm:flex-row">
            <button className={DESTRUCTIVE_ACTION_CLASS} disabled={pending} type="submit">
              {pending ? "Deactivating…" : "Confirm deactivation"}
            </button>
            <button
              className={SECONDARY_ACTION_CLASS}
              disabled={pending}
              onClick={() => setConfirming(false)}
              type="button"
            >
              Cancel
            </button>
          </div>
        </>
      ) : (
        <button
          className={DESTRUCTIVE_ACTION_CLASS}
          onClick={() => setConfirming(true)}
          type="button"
        >
          Deactivate staff
        </button>
      )}
      {state.message ? (
        <p
          aria-live="polite"
          className="rounded-lg border border-border bg-card px-4 py-3 text-sm text-foreground"
          role="status"
        >
          {state.message}
        </p>
      ) : null}
    </form>
  );
}
