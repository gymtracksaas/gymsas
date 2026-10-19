"use client";

import { useTransition } from "react";
import { rejectApplicationAction } from "../_actions/reject-application";

export function RejectApplicationForm({
  applicationId,
  decisionVersion,
}: {
  applicationId: string;
  decisionVersion: number;
}) {
  const [pending, startTransition] = useTransition();
  return (
    <form
      action={(formData) => {
        startTransition(() => {
          rejectApplicationAction(formData);
        });
      }}
    >
      <input type="hidden" name="id" value={applicationId} />
      <input type="hidden" name="version" value={decisionVersion} />
      <button
        type="submit"
        disabled={pending}
        className="rounded bg-rose-600 px-4 py-2 text-white disabled:opacity-50"
      >
        {pending ? "Rejecting..." : "Reject"}
      </button>
    </form>
  );
}
