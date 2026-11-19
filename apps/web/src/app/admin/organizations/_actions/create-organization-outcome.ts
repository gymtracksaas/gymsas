/**
 * Create-organization failure classification (GYM-32).
 *
 * Split out of the Server Action so the status → outcome decision is a pure
 * function the unit-test runner can exercise. The action owns the call; this
 * module owns the meaning of its answer.
 *
 * Classification uses the preserved HTTP status and the safe message that
 * `adminApiErrorMessage()` already produced. Backend message text never reaches
 * this module, so the 409 copy below is a fixed local sentence: the Admin is
 * told what to do (choose another slug) without the server's reason string
 * being echoed back.
 */

export const CREATE_ORGANIZATION_CONFLICT_MESSAGE =
  "Gymtrack already uses this slug. Choose a different slug and try again.";

export const CREATE_ORGANIZATION_INVALID_MESSAGE =
  "Gymtrack rejected these details. Check the fields and try again.";

export type CreateOrganizationOutcomeKind =
  /** The API refused the values. Recoverable: keep the input and edit it. */
  | "invalid"
  /** Slug already taken. The one conflict an Admin can act on directly. */
  | "conflict"
  /** The session expired mid-submit; the action sends the Admin to /login. */
  | "unauthenticated"
  /** Gymtrack or the network is down. Retryable, and not an input problem. */
  | "unavailable"
  /** Anything else, including a lost Platform Admin capability. */
  | "failed";

export interface CreateOrganizationOutcome {
  readonly kind: CreateOrganizationOutcomeKind;
  /** Safe, Admin-facing message. Never contains backend prose. */
  readonly message: string;
}

/**
 * Map a failed create into an outcome.
 *
 * `safeMessage` is the shared Admin mapping (`adminApiErrorMessage`) and is
 * reused verbatim wherever that mapping is already correct. Only 409 is
 * overridden, because the shared lifecycle-conflict copy describes activation
 * preconditions and would be actively misleading on the create screen.
 */
export function describeCreateOrganizationFailure(input: {
  readonly status: number;
  readonly safeMessage: string;
}): CreateOrganizationOutcome {
  const { status, safeMessage } = input;

  if (status === 409) {
    return { kind: "conflict", message: CREATE_ORGANIZATION_CONFLICT_MESSAGE };
  }
  if (status === 401) {
    return { kind: "unauthenticated", message: safeMessage };
  }
  // `0` is the shared transport's "no HTTP response at all" marker, which is an
  // outage rather than a rejected form.
  if (status >= 500 || status === 0) {
    return { kind: "unavailable", message: safeMessage };
  }
  if (status === 400) {
    return { kind: "invalid", message: safeMessage };
  }
  // 403 (access withdrawn) and 404 both fall here: nothing the Admin can fix by
  // editing the form.
  return { kind: "failed", message: safeMessage };
}