import type { Metadata } from "next";

import { ActionLink, ActionRow } from "@/components/actions";
import { AppScreen } from "@/components/app-screen";
import { crossNavigation, pageCopyFor } from "@/lib/ui/auth";
import LoginForm from "./login-form";

export const metadata: Metadata = {
  title: "Sign in · Gymtrack",
  description: "Sign in to Gymtrack.",
};

/**
 * Sign-in screen.
 *
 * Presentation only: authentication itself, the neutral error message and the
 * post-authentication routing contract live in `./login-form` and
 * `@/lib/auth`. This page owns the framing — the title, the lead sentence, and
 * the way out to account creation — and shares the same screen chrome as
 * `/signup`, `/invite`, `/start` and the recovery states.
 */
export default function LoginPage() {
  const copy = pageCopyFor("login");
  const navigation = crossNavigation("login");

  return (
    <AppScreen eyebrow={copy.eyebrow} lead={copy.lead} title={copy.title}>
      <LoginForm />
      <nav aria-label="Create a Gymtrack account" className="mt-8 border-t border-slate-800 pt-6">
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