"use client";

import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { useActionState, useState } from "react";

import { DESTRUCTIVE_ACTION_CLASS, SECONDARY_ACTION_CLASS } from "@/components/actions";
import type { DeactivateStaffAction } from "../actions";
import { StaffResultMessage } from "./staff-result-message";

/**
 * Two-step deactivation: the destructive submit only exists after the Owner
 * explicitly confirms, and the confirmation marker is part of the submitted
 * form so the server action refuses an unconfirmed call too.
 */
export function DeactivateStaffSection({
  action,
  organizationId,
  staffMembershipId,
  canDeactivate,
}: {
  action: DeactivateStaffAction;
  organizationId: string;
  staffMembershipId: string;
  canDeactivate: boolean;
}) {
  const [state, formAction, pending] = useActionState(action, { message: null });
  const [confirming, setConfirming] = useState(false);
  const showForm = canDeactivate && state.outcome !== "success";

  if (!showForm && !state.message) return null;

  const result = state.message ? (
    <StaffResultMessage
      focusOnMount
      message={state.message}
      title={state.outcome === "success" ? "Staff access deactivated" : undefined}
      tone={state.outcome === "success" ? "success" : "error"}
    />
  ) : null;

  if (!showForm) {
    return <div className="max-w-3xl">{result}</div>;
  }

  return (
    <section aria-labelledby="deactivate-staff-title">
      <Card className="max-w-3xl gap-4 rounded-2xl p-5 sm:p-7">
        <h2 className="text-lg font-semibold" id="deactivate-staff-title">Deactivate staff access</h2>
        <p className="text-sm leading-relaxed text-muted-foreground">
          The staff member loses access to this gym immediately, including
          with an access token that is still valid. Their sign-in and any
          other gym membership are unchanged, and their history is retained.
        </p>
        <div>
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
                  <Button variant="unstyled" className={DESTRUCTIVE_ACTION_CLASS} disabled={pending} type="submit">
                    {pending ? "Deactivating…" : "Confirm deactivation"}
                  </Button>
                  <Button variant="unstyled"
                    className={SECONDARY_ACTION_CLASS}
                    disabled={pending}
                    onClick={() => setConfirming(false)}
                    type="button"
                  >
                    Cancel
                  </Button>
                </div>
              </>
            ) : (
              <Button variant="unstyled"
                className={DESTRUCTIVE_ACTION_CLASS}
                onClick={() => setConfirming(true)}
                type="button"
              >
                Deactivate staff
              </Button>
            )}
            {result}
          </form>
        </div>
      </Card>
    </section>
  );
}
