/**
 * Pure decisions for the invitation return flow.
 *
 * Everything that decides "what does the invite screen show" and "does the
 * pending token survive" lives here so it can be unit-tested without rendering
 * React. The rule that makes this safe:
 *
 *   Only a terminal answer from the API destroys the pending token.
 *
 * "Terminal" means exactly two things — the invitation was accepted, or Nest
 * answered `INVITATION_INVALID` (unknown / expired / revoked / already
 * consumed / wrong addressee / wrong role / organization no longer
 * provisioning). Everything else — including `ACCOUNT_UNCONFIRMED`, 401, 5xx,
 * network failure and unexpected rejections — preserves it, because losing the
 * token on a transient failure would strand the invitee with no way forward.
 *
 * No value produced here ever contains the raw token: the only invitation data
 * rendered comes from `ResolvedInvitation`, which is backend-returned.
 */

import type {
  InvitationAcceptResult,
  InvitationFailureStatus,
  InvitationResolveResult,
  ResolvedInvitation,
} from "./contract.ts";

export type PendingInvitationDisposition = "preserve" | "clear";

/**
 * Keep the pending token unless the API terminally rejected it.
 */
export function invitationDisposition(status: InvitationFailureStatus | "resolved" | "accepted") {
  return status === "invalid" || status === "accepted" ? "clear" : "preserve";
}

export function resolveInvitationDisposition(
  result: InvitationResolveResult,
): PendingInvitationDisposition {
  return invitationDisposition(result.status);
}

export function acceptInvitationDisposition(
  result: InvitationAcceptResult,
): PendingInvitationDisposition {
  return invitationDisposition(result.status);
}

export type InviteScreenState =
  /** Reading browser pending state / awaiting the resolve call. */
  | { state: "loading" }
  /** No fragment and no pending invitation. */
  | { state: "no-invitation" }
  /** Unauthenticated; the pending token is preserved and auth is offered. */
  | { state: "sign-in-required" }
  /** `ACCOUNT_UNCONFIRMED`: preserved, email confirmation required first. */
  | { state: "confirmation-required" }
  /** `INVITATION_INVALID`: terminal, pending token already cleared. */
  | { state: "invalid-invitation" }
  | { state: "storage-unavailable" }
  /** API missing/unreachable/5xx: preserved, retry offered. Never "invalid". */
  | { state: "unavailable" }
  /** Unexpected rejection: preserved, generic error. */
  | { state: "failed" }
  | { state: "ready"; invitation: ResolvedInvitation };

export function inviteScreenStateFor(result: InvitationResolveResult): InviteScreenState {
  switch (result.status) {
    case "resolved":
      return { state: "ready", invitation: result.invitation };
    case "unauthenticated":
      return { state: "sign-in-required" };
    case "account-unconfirmed":
      return { state: "confirmation-required" };
    case "invalid":
      return { state: "invalid-invitation" };
    case "unavailable":
      return { state: "unavailable" };
    default:
      return { state: "failed" };
  }
}

/** Same vocabulary for a failed acceptance, so one renderer serves both paths. */
export function inviteScreenStateForAccept(
  status: InvitationFailureStatus,
): Exclude<InviteScreenState, { state: "ready" }> {
  const mapped = inviteScreenStateFor({ status });
  if (mapped.state === "ready") return { state: "failed" };
  return mapped;
}

function formatExpiry(expiresAt: string): string {
  const parsed = new Date(expiresAt);
  if (Number.isNaN(parsed.getTime())) return "non communiquée";
  return parsed.toISOString().replace("T", " ").replace(/\.\d+Z$/, " UTC");
}

/**
 * The complete set of strings the invite screen may show about an invitation.
 * Deliberately built only from backend-returned fields: organization name and
 * id, target role, expiry, and the target email only when the API supplied one.
 * The raw token is not an input here and therefore cannot be an output.
 */
export function invitationSummaryLines(invitation: ResolvedInvitation): string[] {
  const lines = [
    `Salle: ${invitation.organization.name}`,
    `Identifiant de la salle: ${invitation.organization.id}`,
    `Rôle: ${invitation.targetRole}`,
    `État de la salle: ${invitation.organization.status}`,
    `Expire le: ${formatExpiry(invitation.expiresAt)}`,
  ];
  if (invitation.targetEmail) {
    lines.push(`Adresse invitée: ${invitation.targetEmail}`);
  }
  return lines;
}
