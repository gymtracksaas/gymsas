import { NextResponse } from "next/server";
import type { NextRequest } from "next/server";

import { acceptInvitation } from "@/lib/invitations/bridge";
import { relayHttpStatusFor, type InvitationRelayStatus } from "@/lib/invitations/contract";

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

  const result = await acceptInvitation(token);

  if (result.status === "accepted") {
    return NextResponse.json(
      { status: "accepted" satisfies InvitationRelayStatus, membership: result.membership },
      { status: relayHttpStatusFor("accepted") },
    );
  }
  return NextResponse.json(
    { status: result.status satisfies InvitationRelayStatus },
    { status: relayHttpStatusFor(result.status) },
  );
}
