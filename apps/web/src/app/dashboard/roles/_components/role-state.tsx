import type { CustomerFailure } from "@/lib/api/customer-api";
import { WorkspaceFailure } from "../../_components/workspace-failure";
import { roleFailureMessage } from "../contracts";

export function RolesFailure({ failure }: { failure: CustomerFailure }) {
  return <WorkspaceFailure failure={failure} message={roleFailureMessage(failure)} title="Rôles indisponibles" />;
}
