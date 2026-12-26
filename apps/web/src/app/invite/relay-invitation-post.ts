import "server-only";

import { NextResponse } from "next/server";

import {
  relayHttpStatusFor,
  type InvitationAcceptResult,
  type InvitationResolveResult,
} from "@/lib/invitations/contract";

export async function relayInvitationPost(
  request: Request,
  relay: (token: string) => Promise<InvitationAcceptResult | InvitationResolveResult>,
) {
  let payload: unknown;
  try {
    payload = await request.json();
  } catch {
    return NextResponse.json({ status: "failed" }, { status: 400 });
  }

  const token =
    typeof payload === "object" && payload !== null && !Array.isArray(payload) && "token" in payload
      ? payload.token
      : undefined;
  if (typeof token !== "string" || token.length === 0) {
    return NextResponse.json({ status: "failed" }, { status: 400 });
  }

  const result = await relay(token);
  const { status } = result;
  const body =
    result.status === "accepted"
      ? { status, membership: result.membership }
      : result.status === "resolved"
        ? { status, invitation: result.invitation }
        : { status };
  return NextResponse.json(body, { status: relayHttpStatusFor(status) });
}
