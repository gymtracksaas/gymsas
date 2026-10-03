/**
 * Wire contract for the staff-invitation endpoints.
 *
 * Environment-neutral on purpose: types, defensive parsers, and the failure
 * vocabulary are imported by BOTH the server relay (`bridge.ts`) and the
 * browser relay (`client-bridge.ts`). Keeping them here stops a `"use client"`
 * module from importing the server transport, and stops the browser from ever
 * trusting relay-shaped data without re-parsing it.
 *
 * Nothing here reimplements a NestJS business rule. Parsing exists only so the
 * UI can render backend-returned facts and never invent them.
 */

export const INVITATION_RESOLVE_PATH = "/v1/staff-invitations/resolve";
export const INVITATION_ACCEPT_PATH = "/v1/staff-invitations/accept";

/** Upstream application error codes this web layer branches on. */
export const INVITATION_INVALID_CODE = "INVITATION_INVALID";
export const ACCOUNT_UNCONFIRMED_CODE = "ACCOUNT_UNCONFIRMED";

/** Same-request origins that expose the server-side invitation relay. */
export const INVITATION_RESOLVE_ENDPOINT = "/invite/resolve";
export const INVITATION_ACCEPT_ENDPOINT = "/invite/accept";

/**
 * Invitation lifetime is 72h at issue (Nest). A pending-invite continuation
 * window longer than that would be pointless: the API would reject the token as
 * `INVITATION_INVALID` anyway. Bounded well above the signup → email
 * confirmation → callback round trip.
 */
export const MAX_PENDING_INVITATION_AGE_MS = 72 * 60 * 60 * 1000;

export type InvitationOrganizationStatus = "provisioning" | "active" | "suspended";

/** Safe, backend-returned invitation facts. Nothing here is client-derived. */
export interface ResolvedInvitation {
  organization: {
    id: string;
    name: string;
    status: InvitationOrganizationStatus;
  };
  targetEmail: string | null;
  targetRole: string;
  expiresAt: string;
}

export interface AcceptedMembership {
  organizationId: string;
  membershipId: string;
  role: string;
}

/**
 * Failure vocabulary the UI can act on without guessing. Anything not explicitly
 * terminal keeps the pending token.
 */
export type InvitationFailureStatus =
  /** 403 ACCOUNT_UNCONFIRMED — the account still has to confirm its email. */
  | "account-unconfirmed"
  /** 400 INVITATION_INVALID — terminal: unknown, expired, revoked, consumed. */
  | "invalid"
  /** No usable verified session, or the API answered 401. */
  | "unauthenticated"
  /** Missing API configuration, network failure, 5xx, unreadable payload. */
  | "unavailable"
  /** Any other unexpected backend rejection. Not assumed terminal. */
  | "failed";

export type InvitationResolveStatus = "resolved" | InvitationFailureStatus;
export type InvitationAcceptStatus = "accepted" | InvitationFailureStatus;

export type InvitationResolveResult =
  | { status: "resolved"; invitation: ResolvedInvitation }
  | { status: InvitationFailureStatus };

export type InvitationAcceptResult =
  | { status: "accepted"; membership: AcceptedMembership }
  | { status: InvitationFailureStatus };

/** Every status the relay is allowed to emit, resolve and accept alike. */
export type InvitationRelayStatus = InvitationResolveStatus | InvitationAcceptStatus;

export function isInvitationRelayStatus(value: unknown): value is InvitationRelayStatus {
  return (
    value === "resolved" ||
    value === "accepted" ||
    value === "account-unconfirmed" ||
    value === "invalid" ||
    value === "unauthenticated" ||
    value === "unavailable" ||
    value === "failed"
  );
}

/**
 * Endpoint-specific guards. A relay answering with the OTHER endpoint's status
 * (or anything unknown) is treated as a transport problem, never as a verdict.
 */
const RESOLVE_STATUSES: readonly string[] = [
  "resolved",
  "account-unconfirmed",
  "invalid",
  "unauthenticated",
  "unavailable",
  "failed",
];

const ACCEPT_STATUSES: readonly string[] = [
  "accepted",
  "account-unconfirmed",
  "invalid",
  "unauthenticated",
  "unavailable",
  "failed",
];

export function isInvitationResolveStatus(
  value: unknown,
): value is InvitationResolveStatus {
  return typeof value === "string" && RESOLVE_STATUSES.includes(value);
}

export function isInvitationAcceptStatus(
  value: unknown,
): value is InvitationAcceptStatus {
  return typeof value === "string" && ACCEPT_STATUSES.includes(value);
}

export function asRecord(value: unknown): Record<string, unknown> | null {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

export function asNonEmptyString(value: unknown): string | null {
  return typeof value === "string" && value.length > 0 ? value : null;
}

function asOrganizationStatus(value: unknown): InvitationOrganizationStatus | null {
  return value === "provisioning" || value === "active" || value === "suspended"
    ? value
    : null;
}

/**
 * Read only what the API actually returned. `targetEmail` stays `null` unless
 * the backend supplied one; it is never inferred from the signed-in account.
 */
export function parseResolvedInvitation(payload: unknown): ResolvedInvitation | null {
  const record = asRecord(payload);
  if (!record) return null;
  const organization = asRecord(record.organization);
  if (!organization) return null;
  const id = asNonEmptyString(organization.id);
  const name = asNonEmptyString(organization.name);
  const status = asOrganizationStatus(organization.status);
  const targetRole = asNonEmptyString(record.targetRole);
  const expiresAt = asNonEmptyString(record.expiresAt);
  if (!id || !name || !status || !targetRole || !expiresAt) return null;
  return {
    organization: { id, name, status },
    targetEmail: asNonEmptyString(record.targetEmail),
    targetRole,
    expiresAt,
  };
}

export function parseAcceptedMembership(payload: unknown): AcceptedMembership | null {
  const record = asRecord(payload);
  if (!record) return null;
  const organizationId = asNonEmptyString(record.organizationId);
  const membershipId = asNonEmptyString(record.membershipId);
  const role = asNonEmptyString(record.role);
  if (!organizationId || !membershipId || !role) return null;
  return { organizationId, membershipId, role };
}

/**
 * HTTP status our own relay answers with, so a client can tell a terminal
 * invitation verdict from an infrastructure problem without parsing prose.
 */
export function relayHttpStatusFor(status: InvitationRelayStatus): number {
  switch (status) {
    case "resolved":
    case "accepted":
      return 200;
    case "unauthenticated":
      return 401;
    case "account-unconfirmed":
      return 403;
    case "invalid":
      return 400;
    case "unavailable":
      return 503;
    default:
      return 502;
  }
}
