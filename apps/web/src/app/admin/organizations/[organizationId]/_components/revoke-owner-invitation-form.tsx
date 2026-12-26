"use client";

import { useActionState } from "react";

import { Button } from "@/components/ui/button";
import { revokeOwnerInvitationAction } from "../../../actions";
import { initialAdminActionState } from "../../../action-state";
import { ActionError, ConfirmationPrompt, useDestructiveConfirmation } from "./form-controls";

export function RevokeOwnerInvitationForm({
  organizationId,
  invitationId,
}: {
  organizationId: string;
  invitationId: string;
}) {
  const revoke = revokeOwnerInvitationAction.bind(null, organizationId, invitationId);
  const [state, action, pending] = useActionState(revoke, initialAdminActionState);
  const confirmation = useDestructiveConfirmation();
  const { confirming, confirmRef, triggerRef } = confirmation;
  return (
    <form action={action} className="space-y-2">
      <ActionError message={state.error} />
      {confirming ? (
        <ConfirmationPrompt
          confirmButtonClass="rounded-full border border-danger-border px-3 py-1.5 text-sm font-semibold text-danger-foreground transition hover:bg-danger disabled:cursor-wait disabled:opacity-60"
          confirmLabel="Confirm revoke"
          confirmRef={confirmRef}
          consequence="The pending invitation stops working immediately and its link can no longer be used. Issue a replacement if the Owner still needs one."
          onCancel={confirmation.cancel}
          pending={pending}
          title="Confirm revoke invitation"
          triggerRef={triggerRef}
        />
      ) : (
        <Button variant="unstyled"
          className="rounded-full border border-danger-border px-3 py-1.5 text-sm font-semibold text-danger-foreground transition hover:bg-danger disabled:cursor-wait disabled:opacity-60"
          onClick={confirmation.request}
          ref={triggerRef}
          type="button"
        >
          Revoke invitation
        </Button>
      )}
    </form>
  );
}
