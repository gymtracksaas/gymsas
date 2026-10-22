import { NextResponse } from "next/server";
import type { NextRequest } from "next/server";
import { PUBLIC_INVITATION_ACCOUNT_PATH, requestGymtrackPublicApi } from "@/lib/api/server-api";

export async function POST(request: NextRequest) {
  let body: unknown;
  try { body = await request.json(); } catch {
    return NextResponse.json({ status: "invalid" }, { status: 400 });
  }
  try {
    const result = await requestGymtrackPublicApi(PUBLIC_INVITATION_ACCOUNT_PATH, { body });
    if (result.status === 400) return NextResponse.json({ status: "invalid" }, { status: 400 });
    if (result.status >= 200 && result.status < 300 &&
        result.data && typeof result.data === "object" && "eligible" in result.data &&
        typeof result.data.eligible === "boolean") {
      return NextResponse.json({ status: result.data.eligible ? "eligible" : "invalid" });
    }
  } catch { /* Transport failures preserve the pending token for recovery. */ }
  return NextResponse.json({ status: "unavailable" }, { status: 503 });
}
