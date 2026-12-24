"use client";

import { useActionState } from "react";
import { Button } from "@/components/ui/button";
import { submitFirstOwner } from "./first-owner-action";
import type { FirstOwnerStatus } from "./first-owner-data";

export function FirstOwnerForm({ organizationId, eligible, initial }: {
  organizationId: string;
  eligible: boolean;
  initial: FirstOwnerStatus;
}) {
  const [{ result, error }, action, pending] = useActionState(
    submitFirstOwner.bind(null, organizationId),
    { result: initial, error: null },
  );
  const { status, failureCode, deliveryStatus } = result;
  const emailConflict = failureCode === "AUTH_EMAIL_EXISTS";
  const create = eligible && (status === "not_started" || emailConflict);
  const retry = eligible && (status === "claimed" || status === "auth_pending" ||
    status === "reconciliation_required" || failureCode === "AUTH_REQUEST_REJECTED" ||
    failureCode === "PROVISIONING_INTERNAL_ERROR");
  const reissue = status === "finalized" &&
    (deliveryStatus === "pending" || deliveryStatus === "failed" || deliveryStatus === "unknown");
  return (
    <form action={action} className="mt-4 grid max-w-md gap-3" aria-busy={pending}>
      {create && <>
        <label className="grid gap-1 text-sm">Name
          <input name="name" autoComplete="name" className="rounded-md border bg-background p-2" maxLength={120} required />
        </label>
        <label className="grid gap-1 text-sm">Email address
          <input name="email" type="email" autoComplete="email" className="rounded-md border bg-background p-2" maxLength={254} required />
        </label>
        <input type="hidden" name="command" value="create" />
        <Button type="submit" disabled={pending}>Create Owner account</Button>
      </>}
      {emailConflict && <p role="alert">This email address is already in use. Choose another address.</p>}
      {retry && <>
        <p role="status">Creation is in progress or must be resumed.</p>
        <input type="hidden" name="command" value="retry" />
        <Button type="submit" disabled={pending}>Resume creation</Button>
      </>}
      {status === "finalized" && <p role="status">
        {deliveryStatus === "sent" ? "Owner account created. The temporary credentials were sent."
          : "Owner account created. Credential delivery is not confirmed yet."}
      </p>}
      {reissue && <>
        <input type="hidden" name="command" value="reissue" />
        <Button type="submit" disabled={pending}>Reissue credentials</Button>
      </>}
      {!create && !retry && status !== "not_started" && status !== "finalized" && !emailConflict &&
        <p role="alert">Owner account creation is blocked.</p>}
      {pending && <p role="status">Processing…</p>}
      {error && <p role="alert">{error}</p>}
    </form>
  );
}
