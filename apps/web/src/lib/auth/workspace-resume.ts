export const HIDDEN_RECHECK_THRESHOLD_MS = 60_000;

export const WORKSPACE_RESUMED_EVENT = "gymtrack:workspace-resumed";

export type AccessCheckResult =
  | { kind: "valid"; organizationId: string; accessFingerprint: string }
  | { kind: "reauthenticate" }
  | { kind: "denied" }
  | { kind: "changed" }
  | { kind: "unavailable" };

export type ResumeAction = "resume" | "check" | "reset";

export function decideResume(input: {
  sameRevision: boolean;
  reloadPending: boolean;
  checkPending: boolean;
  hiddenMs: number;
  accessFingerprint: string | undefined;
}): ResumeAction {
  if (!input.sameRevision || input.reloadPending) return "reset";
  if (!input.checkPending && input.hiddenMs >= 0 && input.hiddenMs < HIDDEN_RECHECK_THRESHOLD_MS) return "resume";
  return input.accessFingerprint ? "check" : "reset";
}

export type AccessCheckOutcome = "resume" | "retry" | "reset";

export function accessCheckOutcome(
  result: AccessCheckResult,
  expected: { organizationId: string; accessFingerprint: string | undefined },
  sameRevision: boolean,
): AccessCheckOutcome {
  if (!sameRevision) return "reset";
  if (result.kind === "unavailable") return "retry";
  if (result.kind !== "valid" || !expected.accessFingerprint) return "reset";
  return result.organizationId.toLowerCase() === expected.organizationId.toLowerCase()
    && result.accessFingerprint === expected.accessFingerprint ? "resume" : "reset";
}
