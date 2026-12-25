import type { Metadata } from "next";

import { ActionLink, ActionRow } from "@/components/actions";
import { AppScreen } from "@/components/app-screen";
import { crossNavigation, pageCopyFor } from "@/lib/ui/auth";
import LoginForm from "./login-form";

export const metadata: Metadata = {
  title: "Connexion · Gymtrack",
  description: "Connectez-vous à Gymtrack.",
};

/**
 * Sign-in screen.
 *
 * Presentation only: authentication itself, the neutral error message and the
 * post-authentication routing contract live in `./login-form` and
 * `@/lib/auth`. This page owns the framing — the title, the lead sentence, and
 * the way out to account creation — and shares the same screen chrome as
 * `/signup`, `/invite`, `/start` and the recovery states.
 *
 * The credential form sits on its own dark charcoal panel so the single task on
 * the screen reads as one unit; the invitation route out keeps its own separated
 * block below. Fields, labels, copy and the auth contract are untouched.
 */
export default function LoginPage() {
  const copy = pageCopyFor("login");
  const navigation = crossNavigation("login");

  return (
    <AppScreen eyebrow={copy.eyebrow} lead={copy.lead} title={copy.title}>
      <div className="rounded-2xl border border-border bg-card p-5 shadow-sm sm:p-6">
        <LoginForm />
      </div>
      <nav aria-label="Créer un compte Gymtrack" className="mt-8 border-t border-border pt-6">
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
    </AppScreen>
  );
}
