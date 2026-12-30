"use client";

import { useActionState } from "react";

import { Button } from "@/components/ui/button";
import { initialAdminActionState } from "../../../../action-state";
import { confirmSourceDeletedAction, withdrawPreparedImportAction } from "../../../../prepared-import-actions";
import {
  ActionError, ConfirmationPrompt, dangerButtonClass, ghostButtonClass, useDestructiveConfirmation,
} from "../../_components/form-controls";

const COPY = {
  withdraw: {
    open: "Withdraw this import",
    title: "Withdraw this import?",
    consequence: "The Owner can no longer open it, its rows are deleted now and the notification disappears. No member is created.",
    confirm: "Withdraw",
  },
  sourceDeleted: {
    open: "Confirm the file is deleted",
    title: "Is every copy deleted?",
    consequence: "Confirm only after deleting the message, the photos and every copy of the file on our computers.",
    confirm: "Yes, everything is deleted",
  },
} as const;

export function CloseImportForm({ organizationId, draftId, kind }: {
  organizationId: string;
  draftId: string;
  kind: keyof typeof COPY;
}) {
  const command = kind === "withdraw" ? withdrawPreparedImportAction : confirmSourceDeletedAction;
  const [state, action, pending] = useActionState(command.bind(null, organizationId, draftId), initialAdminActionState);
  const confirmation = useDestructiveConfirmation();
  const { confirming, confirmRef, triggerRef } = confirmation;
  const copy = COPY[kind];
  return (
    <form action={action} className="mt-4 space-y-2">
      <ActionError message={state.error} />
      {confirming ? (
        <ConfirmationPrompt
          confirmButtonClass={dangerButtonClass}
          confirmLabel={copy.confirm}
          confirmRef={confirmRef}
          consequence={copy.consequence}
          onCancel={confirmation.cancel}
          pending={pending}
          title={copy.title}
        />
      ) : (
        <Button variant="unstyled" className={`${ghostButtonClass} min-h-11`} onClick={confirmation.request}
          ref={triggerRef} type="button">
          {copy.open}
        </Button>
      )}
    </form>
  );
}
