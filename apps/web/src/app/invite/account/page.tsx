import type { Metadata } from "next";

import { ActionLink, ActionRow } from "@/components/actions";
import { AppScreen } from "@/components/app-screen";
import { getRequestAuth } from "@/lib/api/auth";
import { crossNavigation, pageCopyFor } from "@/lib/ui/auth";
import SignupForm from "../../signup/signup-form";

export const metadata: Metadata = {
  title: "Create account · Gymtrack",
  description: "Create your Gymtrack account.",
};

/**
 * Account creation for a verified outstanding legacy invitation.
 *
 * Dynamic because it needs the request-scoped session state: an already
 * authenticated visitor must be moved on to `/invite` or `/start` instead of
 * starting a second auth flow.
 *
 * The page passes exactly one boolean to the client. The pending invitation is
 * browser-only, so it is read by the client component — no invitation token
 * ever crosses the server/client boundary as a prop.
 */
export const dynamic = "force-dynamic";

export default async function SignupPage() {
  const { user } = await getRequestAuth();
  const copy = pageCopyFor("signup");
  const navigation = crossNavigation("signup");

  return (
    <AppScreen eyebrow={copy.eyebrow} lead={copy.lead} note={copy.note} title={copy.title}>
      <SignupForm authenticated={Boolean(user)} />
      <nav aria-label="Already have an account" className="mt-8 border-t border-slate-800 pt-6">
        <p className="text-sm leading-relaxed text-slate-400">{navigation.prompt}</p>
        <ActionRow>
          {navigation.actions.map((action) => (
            <ActionLink
              key={`${action.emphasis}-${action.href}`}
              emphasis={action.emphasis}
              href={action.href}
            >
              {action.label}
            </ActionLink>
          ))}
        </ActionRow>
      </nav>
    </AppScreen>
  );
}