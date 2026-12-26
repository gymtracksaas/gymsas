import type { CustomerFailure } from "@/lib/api/customer-api";
import { WorkspaceFailure } from "../../_components/workspace-failure";
import { memberFailureMessage } from "../contracts";

export function MemberFailure({ clearHref, failure }: { clearHref?: string; failure: CustomerFailure }) {
  return <WorkspaceFailure clearHref={clearHref} failure={failure} message={memberFailureMessage(failure)} title="Membres indisponibles" />;
}
