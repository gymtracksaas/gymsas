import type { Metadata } from "next";

import { AppScreen } from "@/components/app-screen";
import ForgotPasswordForm from "./forgot-password-form";

export const metadata: Metadata = {
  title: "Mot de passe oublié · Gymtrack",
  description: "Demandez un lien pour choisir un nouveau mot de passe Gymtrack.",
};

export default function ForgotPasswordPage() {
  return (
    <AppScreen
      eyebrow="Espace Gymtrack"
      lead="Saisissez l’adresse e-mail de votre compte. Nous vous enverrons un lien pour choisir un nouveau mot de passe."
      title="Mot de passe oublié ?"
    >
      <div className="rounded-3xl bg-card p-5 sm:p-7">
        <ForgotPasswordForm />
      </div>
    </AppScreen>
  );
}
