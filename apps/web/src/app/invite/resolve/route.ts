import { NextResponse } from "next/server";
import type { NextRequest } from "next/server";

import { resolveInvitation } from "@/lib/invitations/bridge";
import { relayHttpStatusFor, type InvitationRelayStatus } from "@/lib/invitations/contract";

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
  let payload: unknown;
  try {
    payload = await request.json();
  } catch {
    return NextResponse.json({ status: "failed" satisfies InvitationRelayStatus }, { status: 400 });
  }

  const token =
    typeof payload === "object" && payload !== null && !Array.isArray(payload)
      ? (payload as { token?: unknown }).token
      : undefined;
  if (typeof token !== "string" || token.length === 0) {
    return NextResponse.json({ status: "failed" satisfies InvitationRelayStatus }, { status: 400 });
  }

  const result = await resolveInvitation(token);

  if (result.status === "resolved") {
    return NextResponse.json(
      { status: "resolved" satisfies InvitationRelayStatus, invitation: result.invitation },
      { status: relayHttpStatusFor("resolved") },
    );
  }
  return NextResponse.json(
    { status: result.status satisfies InvitationRelayStatus },
    { status: relayHttpStatusFor(result.status) },
  );
}
