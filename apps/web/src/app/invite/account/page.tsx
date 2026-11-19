import type { Metadata } from "next";
import type { ReactNode } from "react";

import { ActionLink, ActionRow } from "@/components/actions";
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
    <AccountFrame eyebrow={copy.eyebrow} lead={copy.lead} note={copy.note} title={copy.title}>
      <SignupForm authenticated={Boolean(user)} />
      <nav aria-label="Already have an account" className="mt-8 border-t border-border pt-6">
        <p className="text-sm leading-relaxed text-muted-foreground">{navigation.prompt}</p>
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
    </AccountFrame>
  );
}

/**
 * Centred identity frame, presentation only.
 *
 * Route-local so the invitation account screen can use the workspace's semantic
 * dark surface (`bg-background` / `text-foreground` / `text-muted-foreground`,
 * mirroring `/invite` and the recovery screens) without changing the shared
 * non-dashboard shell other screens still use. It keeps the same contract: one
 * `main`, one capped readable column, one `h1`, and no staff sidebar.
 */
function AccountFrame({
  eyebrow,
  title,
  lead,
  note,
  children,
}: {
  eyebrow: string;
  title: string;
  lead?: string;
  note?: string;
  children: ReactNode;
}) {
  return (
    <main className="dark flex min-h-screen flex-col justify-center bg-background px-4 py-10 text-foreground sm:px-6 sm:py-14">
      <div className="mx-auto w-full max-w-md">
        <div className="flex items-center gap-3">
          <span aria-hidden="true" className="h-px w-8 shrink-0 bg-emerald-400" />
          <p className="text-xs font-semibold tracking-[0.2em] text-emerald-400 uppercase">
            {eyebrow}
          </p>
        </div>
        <h1 className="mt-4 text-2xl font-semibold tracking-tight text-balance sm:text-3xl">
          {title}
        </h1>
        {lead ? (
          <p className="mt-3 text-[15px] leading-relaxed text-muted-foreground sm:text-base">
            {lead}
          </p>
        ) : null}
        {note ? (
          <p className="mt-2 text-sm leading-relaxed text-muted-foreground">{note}</p>
        ) : null}
        <div className="mt-8">{children}</div>
      </div>
    </main>
  );
}
