/**
 * Browser deadline for one Book a Demo submission.
 *
 * The upstream API transport already bounds its own request at 10 s
 * (`requestGymtrackPublicApi`), so the browser gives that deadline room to
 * complete normally before it aborts. The same signal covers the response body
 * read: aborting the controller cancels a stalled fetch or body stream, and the
 * caller reports the neutral "could not confirm" outcome instead of success.
 */
export const SUBMISSION_DEADLINE_MS = 15_000;

export interface SubmissionDeadline {
  readonly signal: AbortSignal;
  /** Whether the deadline elapsed rather than the request settling. */
  readonly expired: () => boolean;
  /** Clear the timer; safe to call more than once. */
  readonly dispose: () => void;
}

export function createSubmissionDeadline(
  timeoutMs: number = SUBMISSION_DEADLINE_MS,
): SubmissionDeadline {
  const controller = new AbortController();
  let expired = false;
  const timer = setTimeout(() => {
    expired = true;
    controller.abort();
  }, timeoutMs);
  return {
    signal: controller.signal,
    expired: () => expired,
    dispose: () => clearTimeout(timer),
  };
}
