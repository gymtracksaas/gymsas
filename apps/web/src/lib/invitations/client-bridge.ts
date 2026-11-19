"use client";

/**
 * Browser → same-origin relay for the two invitation operations.
 *
 * The browser cannot call `POST /v1/staff-invitations/*` directly: those
 * endpoints sit behind the Vercel deployment-protection bypass, which is a
 * server-only secret and must never be shipped to a client bundle. These
 * helpers call this app's own Route Handlers, which use the server bridge
 * (`@/lib/invitations/bridge`).
 *
 * The raw token travels in a JSON body to our own origin — never in a URL, so
 * it cannot land in an access log, a `Referer`, or browser history.
 *
 * Relay payloads are re-parsed with the shared contract parsers: a relay
 * response is treated as untrusted input, so a malformed or unfamiliar shape
 * degrades to `unavailable` (token preserved) rather than to a verdict.
 */

import {
  INVITATION_ACCEPT_ENDPOINT,
  INVITATION_RESOLVE_ENDPOINT,
  isInvitationAcceptStatus,
  isInvitationResolveStatus,
  parseAcceptedMembership,
  parseResolvedInvitation,
  type InvitationAcceptResult,
  type InvitationResolveResult,
  type InvitationRelayStatus,
} from "./contract.ts";

async function postInvitation<S extends InvitationRelayStatus>(
  endpoint: string,
  token: string,
  isExpectedStatus: (value: unknown) => value is S,
): Promise<{ status: S | "unavailable"; body: unknown }> {
  let response: Response;
  try {
    response = await fetch(endpoint, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ token }),
      cache: "no-store",
    });
  } catch {
    // Unreachable relay or offline: unavailable, never "invalid".
    return { status: "unavailable", body: null };
  }

  let body: unknown = null;
  try {
    body = await response.json();
  } catch {
    body = null;
  }

  const status =
    typeof body === "object" && body !== null && "status" in body
      ? (body as { status: unknown }).status
      : undefined;
  if (!isExpectedStatus(status)) {
    // A shape we do not understand — including the other endpoint's status — is
    // a transport problem, not an invitation verdict. Treat it as unavailable so
    // the pending token is preserved.
    return { status: "unavailable", body: null };
  }
  return { status, body };
}

export async function requestInvitationResolve(token: string): Promise<InvitationResolveResult> {
  const { status, body } = await postInvitation(
    INVITATION_RESOLVE_ENDPOINT,
    token,
    isInvitationResolveStatus,
  );
  if (status !== "resolved") return { status };
  const invitation = parseResolvedInvitation((body as { invitation?: unknown })?.invitation);
  if (!invitation) return { status: "unavailable" };
  return { status: "resolved", invitation };
}

export async function requestInvitationAccept(token: string): Promise<InvitationAcceptResult> {
  const { status, body } = await postInvitation(
    INVITATION_ACCEPT_ENDPOINT,
    token,
    isInvitationAcceptStatus,
  );
  if (status !== "accepted") return { status };
  const membership = parseAcceptedMembership((body as { membership?: unknown })?.membership);
  if (!membership) return { status: "unavailable" };
  return { status: "accepted", membership };
}
