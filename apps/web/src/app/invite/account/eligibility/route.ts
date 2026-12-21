import { NextResponse } from "next/server";
import type { NextRequest } from "next/server";
import { PUBLIC_INVITATION_ACCOUNT_PATH, requestGymtrackPublicApi } from "@/lib/api/server-api";
import { readBoundedJsonBody } from "@/lib/demo-requests/bounded-body";

export async function POST(request: NextRequest) {
  const read = await readBoundedJsonBody(request);
  if (!read.ok) {
    return NextResponse.json(
      { status: "invalid" },
      { status: read.reason === "invalid" ? 400 : 413 },
    );
  }
  const body = read.value;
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
