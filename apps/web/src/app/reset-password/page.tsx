import type { Metadata } from "next";

import { AppScreen } from "@/components/app-screen";
import ResetPasswordForm from "./reset-password-form";

export const metadata: Metadata = {
  title: "Choose a new password · Gymtrack",
  description: "Choose a new Gymtrack password.",
};

export default function ResetPasswordPage() {
  return (
    <AppScreen eyebrow="Gymtrack Space" title="Choose a new password">
      <div className="rounded-2xl border border-border bg-card p-5 shadow-sm sm:p-6">
        <ResetPasswordForm />
      </div>
    </AppScreen>
  );
}
