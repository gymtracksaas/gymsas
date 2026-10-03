import { AppScreen } from "@/components/app-screen";
import { getMeContext } from "@/lib/api/me-context";
import { toStartRoutingContext } from "@/lib/auth/start-routing";
import { APP_EYEBROW } from "@/lib/ui/presentation";
import StartRouter from "./start-router";

/**
 * Canonical post-authentication decision route (GYM-31).
 *
 * Server component. It resolves the verified access context and passes down a
 * deliberately minimal projection — a status, a boolean, and a count — via
 * `StartRouter`. No organization name, id, or email crosses into client props,
 * and no invitation token can: pending invitation state is browser-only and is
 * read by the client component, never by this server component.
 *
 * `force-dynamic` because the result depends on the request-scoped Supabase
 * session and must never be cached or prerendered.
 */
export const dynamic = "force-dynamic";

export default async function StartPage() {
  const context = toStartRoutingContext(await getMeContext());
  return (
    <AppScreen
      eyebrow={APP_EYEBROW}
      lead="Gymtrack decides which workspace to open from this account and this browser."
      title="Choosing your workspace"
      width="wide"
    >
      <StartRouter context={context} />
    </AppScreen>
  );
}