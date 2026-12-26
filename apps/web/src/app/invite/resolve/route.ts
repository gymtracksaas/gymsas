import type { NextRequest } from "next/server";

import { resolveInvitation } from "@/lib/invitations/bridge";
import { relayInvitationPost } from "../relay-invitation-post";

/**
 * POST /invite/resolve — same-origin relay onto
 * `POST /v1/staff-invitations/resolve`.
 *
 * Server-only by construction: the NestJS endpoint needs the Vercel protection
 * bypass, which must not exist in a browser bundle. The browser posts the raw
 * token in the request body; it is forwarded as `{ token }` and never appears in
 * a URL, a log line, or the response body.
 *
 * Nothing is logged here — not the token, not the body, not the upstream error.
 * Responses carry a status the client can branch on plus, on success only, the
 * backend-returned invitation facts.
 */
export const dynamic = "force-dynamic";

export async function POST(request: NextRequest) {
  return relayInvitationPost(request, resolveInvitation);
}
