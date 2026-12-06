import { ActionLink } from "@/components/actions";
import { AppScreen } from "@/components/app-screen";
import type { CustomerFailure } from "@/lib/api/customer-api";
import { APP_EYEBROW } from "@/lib/ui/presentation";
import { planFailureMessage } from "../contracts";
import { WorkspaceScopeClear } from "../../_components/dashboard-shell";

export function PlanFailure({ embedded = false, failure, message }: { embedded?: boolean; failure: CustomerFailure; message?: string }) {
  const auth = failure === "unauthenticated";
  return (
    <>
      <WorkspaceScopeClear />
      <AppScreen embedded={embedded} eyebrow={APP_EYEBROW} title="Plans are unavailable" lead={message ?? planFailureMessage(failure)} width="wide">
      <div className="flex flex-col gap-3 sm:flex-row">
        <ActionLink emphasis="primary" href={auth ? "/login" : "/dashboard"}>{auth ? "Sign in" : "Back to dashboard"}</ActionLink>
        <ActionLink emphasis="secondary" href="/select-organization">Switch organization</ActionLink>
      </div>
    </AppScreen>
    </>
  );
}
