import type { CustomerFailure } from "@/lib/api/customer-api";
import { WorkspaceFailure } from "../../_components/workspace-failure";
import { staffFailureMessage } from "../contracts";

export function StaffFailure({ failure }: { failure: CustomerFailure }) {
  return <WorkspaceFailure failure={failure} message={staffFailureMessage(failure)} title="Équipe indisponible" />;
}
