import type { CustomerFailure } from "@/lib/api/customer-api";
import { WorkspaceFailure } from "../../../_components/workspace-failure";
import { memberFailureMessage } from "../../contracts";

export function AutoArchiveFailure({ failure }: { failure: CustomerFailure }) {
  return (
    <WorkspaceFailure
      failure={failure}
      message={memberFailureMessage(failure)}
      title="Archivage automatique indisponible"
    />
  );
}
