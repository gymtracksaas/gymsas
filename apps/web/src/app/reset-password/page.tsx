import type { Metadata } from "next";

import { AppScreen } from "@/components/app-screen";
import ResetPasswordForm from "./reset-password-form";

export const metadata: Metadata = {
  title: "Nouveau mot de passe · Gymtrack",
  description: "Choisissez un nouveau mot de passe Gymtrack.",
};

export default function ResetPasswordPage() {
  return (
    <AppScreen eyebrow="Espace Gymtrack" title="Choisissez un nouveau mot de passe">
      <div className="rounded-2xl border border-border bg-card p-5 shadow-sm sm:p-6">
        <ResetPasswordForm />
      </div>
    </AppScreen>
  );
}
