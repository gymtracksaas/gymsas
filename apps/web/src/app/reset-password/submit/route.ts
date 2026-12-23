import { relayPasswordRecovery } from "../../../lib/api/password-recovery.ts";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

export async function POST(request: Request): Promise<Response> {
  return relayPasswordRecovery(request, "complete");
}
