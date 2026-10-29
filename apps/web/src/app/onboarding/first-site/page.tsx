import { redirect } from "next/navigation";
import { AppScreen } from "@/components/app-screen";
import { LogoutForm } from "@/components/actions";
import { getFirstSite } from "@/lib/api/first-site";
import { FirstSiteForm } from "./first-site-form";
const blockedMessages = {
  hold: "Organization setup is on hold. A Platform Admin must review and resume it before you create a site.",
  owner_count: "Activation requires exactly one active Owner. A Platform Admin must review the organization memberships.",
  site_exists: "This organization already has a site. A Platform Admin must review setup before activation.",
  already_completed: "Setup was already completed with different details. Check setup status to open your workspace.",
};
export const dynamic = "force-dynamic";
export default async function FirstSitePage() {
  const result = await getFirstSite();
  if (result.kind === "unauthenticated") redirect("/login");
  if (result.kind === "loaded" && result.status.state === "completed")
    redirect("/dashboard");
  return (
    <AppScreen
      eyebrow="Gymtrack"
      title="Create your first site"
      lead="Complete your organization setup."
      width="wide"
    >
      {result.kind === "loaded" && result.status.state === "ready" ? (
        <FirstSiteForm timezone={result.status.timezone} />
      ) : (
        <div className="space-y-4">
          <p role="status">
            {result.kind === "unavailable"
              ? "Setup status is unavailable. Try again; no setup decision was made."
              : result.kind === "loaded" && result.status.state === "blocked"
                ? blockedMessages[result.status.reason]
                : result.kind === "denied" && result.credentialReview
                  ? "Credential onboarding must be reviewed before first-site setup."
                  : "First-site access could not be confirmed. A Platform Admin must review this account's provisioning record."}
          </p>
          {result.kind === "denied" && result.credentialReview ? (
            <a className="inline-block underline" href="/start">Review credential onboarding</a>
          ) : result.kind === "unavailable" ? (
            <a className="inline-block underline" href="/onboarding/first-site">Try again</a>
          ) : null}
          <LogoutForm label="Sign out" />
        </div>
      )}
    </AppScreen>
  );
}
