import type { CustomerFailure } from "@/lib/api/customer-api";
import { WorkspaceFailure } from "../../_components/workspace-failure";
import { memberFailureMessage } from "../contracts";

export function MemberFailure({ clearHref, failure, inDialog }: { clearHref?: string; failure: CustomerFailure; inDialog?: boolean }) {
  return <WorkspaceFailure clearHref={clearHref} failure={failure} inDialog={inDialog} message={memberFailureMessage(failure)} title="Membres indisponibles" />;
}
