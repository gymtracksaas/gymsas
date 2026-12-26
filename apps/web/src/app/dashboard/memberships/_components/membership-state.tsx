import { redirect } from "next/navigation";
import type { CustomerFailure } from "@/lib/api/customer-api";
import { SESSION_INVALIDATED_REAUTH_PATH } from "@/lib/api/workspace-bootstrap";
import { WorkspaceFailure } from "../../_components/workspace-failure";
import { membershipFailureMessage } from "../contracts";

export function MembershipFailure({ clearHref, code, failure }: { clearHref?: string; code?: string; failure: CustomerFailure }) {
  if (failure === "unauthenticated") redirect(code === "SESSION_INVALIDATED" ? SESSION_INVALIDATED_REAUTH_PATH : "/login");
  return <WorkspaceFailure clearHref={clearHref} failure={failure} message={membershipFailureMessage(failure)} title="Abonnements indisponibles" />;
}
