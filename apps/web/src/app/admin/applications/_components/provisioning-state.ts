import type { AdminProvisioningState } from "@/lib/api/admin";

/**
 * The provisioning state an Admin sees (GYM-78).
 *
 * The persisted operation is the only source of truth: the browser never
 * keeps a provisioning state of its own, and the retry control is offered
 * only when the SERVER says the operation is resumable. The lease, the
 * attempt and the fence rules stay in the API.
 *
 * Every sentence is fixed here. The API's prose is never rendered, and no
 * state claims that the gym is active, that the Owner can sign in or that a
 * credential was sent: the organization is provisioning with zero sites, and
 * the credential flow belongs to GYM-79.
 */

export const APPROVAL_IN_PROGRESS_MESSAGE =
  "Approval is already in progress for this application.";

export const APPROVAL_STALLED_MESSAGE =
  "Approval accepted — provisioning pending. Provisioning has stalled. An Admin can retry provisioning.";

export const APPROVAL_FAILED_RETRYABLE_MESSAGE =
  "Approval was accepted, but provisioning did not finish at a known stage. An Admin can retry provisioning.";

export const APPROVAL_FAILED_TERMINAL_MESSAGE =
  "Approval was accepted, but Gymtrack cannot provision this application automatically. An Admin must follow up with the applicant.";

export const APPROVAL_RECONCILIATION_MESSAGE =
  "This application needs reconciliation. Gymtrack did not confirm the outcome, so no automatic retry is sent and none can be started until the outcome is reconciled.";

export const APPROVAL_HELD_MESSAGE = "Provisioning is on hold. An Admin must resume it.";

export const APPROVAL_COMPLETE_MESSAGE =
  "Provisioning complete. The gym and its protected Owner exist, and the gym has no site yet.";

export type AdminProvisioningPresentation =
  | { readonly kind: "not_started" }
  | { readonly kind: "in_progress"; readonly message: string }
  | { readonly kind: "stalled"; readonly message: string; readonly retryable: boolean }
  | { readonly kind: "failed"; readonly message: string; readonly retryable: boolean }
  | { readonly kind: "reconciliation_required"; readonly message: string }
  | { readonly kind: "held"; readonly message: string }
  | { readonly kind: "complete"; readonly message: string };

/** Whether a worker still holds the lease of the operation. */
function leaseIsLive(provisioning: AdminProvisioningState, now: Date): boolean {
  if (provisioning.leaseExpiresAt === null) return false;
  const expires = Date.parse(provisioning.leaseExpiresAt);
  if (Number.isNaN(expires)) return false;
  return expires > now.getTime();
}

/**
 * Describe the persisted provisioning state.
 *
 * `now` is the moment of the read. A live lease means an attempt really is
 * running, so it wins over every other state.
 */
export function describeAdminProvisioningState(
  provisioning: AdminProvisioningState | null,
  now: Date = new Date(),
): AdminProvisioningPresentation {
  if (!provisioning) return { kind: "not_started" };
  if (provisioning.status === "finalized") {
    return { kind: "complete", message: APPROVAL_COMPLETE_MESSAGE };
  }
  if (provisioning.status === "held") {
    return { kind: "held", message: APPROVAL_HELD_MESSAGE };
  }
  if (provisioning.status === "reconciliation_required") {
    return { kind: "reconciliation_required", message: APPROVAL_RECONCILIATION_MESSAGE };
  }
  if (leaseIsLive(provisioning, now)) {
    return { kind: "in_progress", message: APPROVAL_IN_PROGRESS_MESSAGE };
  }
  if (provisioning.status === "failed") {
    return {
      kind: "failed",
      message: provisioning.retryable
        ? APPROVAL_FAILED_RETRYABLE_MESSAGE
        : APPROVAL_FAILED_TERMINAL_MESSAGE,
      retryable: provisioning.retryable,
    };
  }
  return {
    kind: "stalled",
    message: APPROVAL_STALLED_MESSAGE,
    retryable: provisioning.retryable,
  };
}
