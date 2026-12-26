import type { CustomerFailure } from "@/lib/api/customer-api";
import { WorkspaceFailure } from "../../_components/workspace-failure";
import { planFailureMessage } from "../contracts";

export function PlanFailure({ clearHref, embedded, failure }: { clearHref?: string; embedded?: boolean; failure: CustomerFailure }) {
  return <WorkspaceFailure clearHref={clearHref} embedded={embedded} failure={failure} message={planFailureMessage(failure)} title="Formules indisponibles" />;
}
