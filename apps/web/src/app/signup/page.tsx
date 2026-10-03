import type { Metadata } from "next";

import { getRequestAuth } from "@/lib/api/auth";
import SignupForm from "./signup-form";

export const metadata: Metadata = {
  title: "Create account",
  description: "Create your Gymtrack account.",
};

/**
 * Public signup route.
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

  return (
    <main className="flex min-h-screen items-center justify-center bg-slate-950 px-6 text-white">
      <div className="w-full max-w-md">
        <p className="mb-4 text-sm font-semibold uppercase tracking-widest text-emerald-400">
          Gymtrack Space
        </p>
        <h1 className="text-3xl font-semibold tracking-tight">Create account</h1>
        <p className="mt-3 text-slate-300">
          Use the email address your invitation was sent to.
        </p>
        <SignupForm authenticated={Boolean(user)} />
      </div>
    </main>
  );
}
