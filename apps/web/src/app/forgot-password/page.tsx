import type { Metadata } from "next";

import { AppScreen } from "@/components/app-screen";
import ForgotPasswordForm from "./forgot-password-form";

export const metadata: Metadata = {
  title: "Forgot password · Gymtrack",
  description: "Ask for a Gymtrack password reset link.",
};

export default function ForgotPasswordPage() {
  return (
    <AppScreen
      eyebrow="Gymtrack Space"
      lead="Enter your account email and we will send you a reset link."
      title="Forgot password?"
    >
      <div className="rounded-2xl border border-border bg-card p-5 shadow-sm sm:p-6">
        <ForgotPasswordForm />
      </div>
    </AppScreen>
  );
}
