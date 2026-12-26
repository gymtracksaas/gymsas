import type { NextRequest } from "next/server";

import { acceptInvitation } from "@/lib/invitations/bridge";
import { relayInvitationPost } from "../relay-invitation-post";

/**
 * POST /invite/accept — same-origin relay onto
 * `POST /v1/staff-invitations/accept`.
 *
 * Server-only by construction: the NestJS endpoint needs the Vercel protection
 * bypass, which must not exist in a browser bundle. The raw token is forwarded
 * as `{ token }` and never appears in a URL, a log line, or the response body.
 *
 * The NestJS service remains the single authorization boundary: it decides
 * confirmed-account state, exact-email match, target role, lifecycle,
 * one-active-Owner, replay/expiry/revocation and consumption. This relay
 * decides nothing.
 */
export const dynamic = "force-dynamic";

export async function POST(request: NextRequest) {
  return relayInvitationPost(request, acceptInvitation);
}
