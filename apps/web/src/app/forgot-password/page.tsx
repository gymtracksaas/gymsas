import type { Metadata } from "next";

import { AppScreen } from "@/components/app-screen";
import ForgotPasswordForm from "./forgot-password-form";

export const metadata: Metadata = {
  title: "Mot de passe · Gymtrack",
  description: "Demandez un lien pour choisir un nouveau mot de passe Gymtrack.",
};

export default async function ForgotPasswordPage({ searchParams }: { searchParams: Promise<{ intent?: string }> }) {
  const changing = (await searchParams).intent === "change";
  return (
    <AppScreen
      eyebrow="Espace Gymtrack"
      lead="Saisissez l’adresse e-mail de votre compte. Nous vous enverrons un lien pour choisir un nouveau mot de passe."
      title={changing ? "Changer le mot de passe" : "Mot de passe oublié ?"}
    >
      <div className="rounded-3xl bg-card p-5 sm:p-7">
        <ForgotPasswordForm returnToDashboard={changing} />
      </div>
    </AppScreen>
  );
}
