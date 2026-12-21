import { cookies } from "next/headers";
import { NextResponse } from "next/server";
import { createServerSupabaseClient } from "@/lib/supabase/server";
import { decodeSessionTimeout, encodeSessionTimeout, SESSION_COOKIE_RETENTION_SECONDS, SESSION_TIMEOUT_COOKIE, sessionTimeoutExpired, sessionTimeoutRemaining } from "@/lib/auth/session-timeout";

export const dynamic = "force-dynamic";

async function verifiedState() {
  const cookieStore = await cookies();
  const state = decodeSessionTimeout(cookieStore.get(SESSION_TIMEOUT_COOKIE)?.value);
  if (!state) return null;
  const supabase = await createServerSupabaseClient();
  const { data } = await supabase.auth.getClaims();
  const sessionId = data?.claims?.session_id;
  if (typeof sessionId !== "string" || sessionTimeoutExpired(state, sessionId)) return null;
  return { cookieStore, state };
}

export async function GET() {
  const verified = await verifiedState();
  if (!verified) return NextResponse.json({ active: false }, { status: 401, headers: { "cache-control": "no-store" } });
  return NextResponse.json({ active: true, ...sessionTimeoutRemaining(verified.state) }, { headers: { "cache-control": "no-store" } });
}

export async function POST(request: Request) {
  const host = request.headers.get("host");
  const protocol = new URL(request.url).protocol;
  if (!host || request.headers.get("origin") !== protocol + "//" + host) {
    return new NextResponse(null, { status: 403 });
  }
  const verified = await verifiedState();
  if (!verified) return NextResponse.json({ active: false }, { status: 401, headers: { "cache-control": "no-store" } });
  const state = { ...verified.state, lastActivityAt: Date.now() };
  verified.cookieStore.set(SESSION_TIMEOUT_COOKIE, encodeSessionTimeout(state), {
    path: "/", httpOnly: true, sameSite: "lax", secure: new URL(request.url).protocol === "https:", maxAge: SESSION_COOKIE_RETENTION_SECONDS,
  });
  return NextResponse.json({ active: true, ...sessionTimeoutRemaining(state) }, { headers: { "cache-control": "no-store" } });
}
