/**
 * Server-side invitation bridge.
 *
 * Thin, authoritative-preserving relay onto the two existing NestJS endpoints:
 *   POST /v1/staff-invitations/resolve
 *   POST /v1/staff-invitations/accept
 *
 * Deliberately dumb:
 * - the raw token travels ONLY in the JSON body, never in the URL;
 * - requests go through `requestGymtrackApi`, so the Vercel protection bypass
 *   stays server-side and never reaches a browser bundle;
 * - email comparison, role validation, lifecycle validation, replay/expiry/
 *   revocation checks and confirmed-account validation remain Nest's job. This
 *   module implements none of them and must not grow any;
 * - payloads are validated only far enough to render safe, non-inferred fields.
 *   Anything unusable becomes a generic failure, never a fabricated
 *   organization, role, email or expiry.
 *
 * Server-only: never import from a `"use client"` module.
 */

import {
  tryRequestGymtrackApi,
  type GymtrackApiAuthResolver,
  type GymtrackApiFetcher,
} from "../api/server-api.ts";
import {
  ACCOUNT_UNCONFIRMED_CODE,
  INVITATION_ACCEPT_PATH,
  INVITATION_INVALID_CODE,
  INVITATION_RESOLVE_PATH,
  parseAcceptedMembership,
  parseResolvedInvitation,
  type AcceptedMembership,
  type InvitationAcceptResult,
  type InvitationFailureStatus,
  type InvitationResolveResult,
  type ResolvedInvitation,
} from "./contract.ts";

export type {
  AcceptedMembership,
  InvitationAcceptResult,
  InvitationFailureStatus,
  InvitationResolveResult,
  ResolvedInvitation,
};
export { INVITATION_ACCEPT_PATH, INVITATION_RESOLVE_PATH };

/**
 * Map a transport failure onto the invitation failure vocabulary. Application
 * codes are checked before the generic status handling, so a 403
 * `ACCOUNT_UNCONFIRMED` is never mistaken for a generic rejection and a 400
 * `INVITATION_INVALID` is never mistaken for a transport problem.
 */
export function invitationFailureFor(failure: {
  kind: string;
  status: number;
  code?: string;
}): InvitationFailureStatus {
  if (failure.code === ACCOUNT_UNCONFIRMED_CODE) return "account-unconfirmed";
  if (failure.code === INVITATION_INVALID_CODE) return "invalid";
  if (failure.kind === "unauthenticated" || failure.status === 401) return "unauthenticated";
  if (failure.kind === "unconfigured" || failure.status === 0 || failure.status >= 500) {
    return "unavailable";
  }
  return "failed";
}

export interface InvitationBridgeDeps {
  fetcher?: GymtrackApiFetcher;
  resolveAuth?: GymtrackApiAuthResolver;
}

/** Body is exactly `{ token }` — the endpoint rejects any other shape. */
function invitationBody(token: string): { token: string } {
  return { token };
}

/** `POST /v1/staff-invitations/resolve`. Never throws. */
export async function resolveInvitation(
  token: string,
  deps: InvitationBridgeDeps = {},
): Promise<InvitationResolveResult> {
  const result = await tryRequestGymtrackApi<unknown>(INVITATION_RESOLVE_PATH, {
    method: "POST",
    body: invitationBody(token),
    ...(deps.fetcher ? { fetcher: deps.fetcher } : {}),
    ...(deps.resolveAuth ? { resolveAuth: deps.resolveAuth } : {}),
  });
  if (!result.ok) return { status: invitationFailureFor(result.error) };

  const invitation: ResolvedInvitation | null = parseResolvedInvitation(result.data);
  if (!invitation) return { status: "failed" };
  return { status: "resolved", invitation };
}

/** `POST /v1/staff-invitations/accept`. Never throws. */
export async function acceptInvitation(
  token: string,
  deps: InvitationBridgeDeps = {},
): Promise<InvitationAcceptResult> {
  const result = await tryRequestGymtrackApi<unknown>(INVITATION_ACCEPT_PATH, {
    method: "POST",
    body: invitationBody(token),
    ...(deps.fetcher ? { fetcher: deps.fetcher } : {}),
    ...(deps.resolveAuth ? { resolveAuth: deps.resolveAuth } : {}),
  });
  if (!result.ok) return { status: invitationFailureFor(result.error) };

  const membership: AcceptedMembership | null = parseAcceptedMembership(result.data);
  if (!membership) return { status: "failed" };
  return { status: "accepted", membership };
}
