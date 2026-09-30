import type { Metadata } from "next";
import LoginForm from "./login-form";

export const metadata: Metadata = {
  title: "Sign in",
  description: "Sign in to Gymtrack.",
};

export default function LoginPage() {
  return (
    <main className="flex min-h-screen items-center justify-center bg-slate-950 px-6 text-white">
      <div className="w-full max-w-md">
        <p className="mb-4 text-sm font-semibold uppercase tracking-widest text-emerald-400">
          Gymtrack Space
        </p>
        <h1 className="text-3xl font-semibold tracking-tight">Sign in</h1>
        <p className="mt-3 text-slate-300">
          Use your gym account email and password.
        </p>
        <LoginForm />
      </div>
    </main>
  );
}
