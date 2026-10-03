"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import type { FormEvent } from "react";

import { createBrowserSupabaseClient } from "@/lib/supabase/client";
import { SIGNUP_GENERIC_ERROR, postAuthDestination } from "@/lib/auth/auth-flow";
import { submitSignup } from "@/lib/auth/signup-submit";
import { hasPendingInvitation } from "@/lib/invitations/pending-invitation-browser";

/**
 * Account creation with `supabase.auth.signUp` on the publishable browser
 * client. There is no service-role key, no Supabase admin API call, no browser
 * secret, and no direct write to a Gymtrack business table — membership is
 * created exclusively by `POST /v1/staff-invitations/accept` on the server,
 * behind the NestJS authorization boundary.
 *
 * Messaging is deliberately neutral. Provider errors are never surfaced,
 * verbatim or paraphrased, because common "user already registered" messages
 * turn signup into an account-existence oracle.
 *
 * `emailRedirectTo` points only at the application callback and never embeds an
 * invitation token or a return target — both would put a one-time secret, or an
 * attacker-controlled destination, into a query string.
 */
export default function SignupForm({ authenticated }: { authenticated: boolean }) {
  const router = useRouter();
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [message, setMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState(false);

  // An already signed-in visitor must not start a second signup/session flow.
  // Pending invitation takes priority so the invitation is not stranded.
  useEffect(() => {
    if (!authenticated) return;
    router.replace(postAuthDestination(hasPendingInvitation()));
    router.refresh();
  }, [authenticated, router]);

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError(null);
    setMessage(null);
    setPending(true);
    try {
      const result = await submitSignup({
        email,
        password,
        origin: window.location.origin,
        // Read again at submit time: the invite fragment may have been captured
        // since this form mounted.
        hasPendingInvitation: hasPendingInvitation(),
        supabase: createBrowserSupabaseClient(),
      });
      if (result.kind === "failed") {
        setError(result.message);
        return;
      }
      if (result.kind === "session-established") {
        router.replace(result.destination);
        router.refresh();
        return;
      }
      setMessage(result.message);
    } catch {
      setError(SIGNUP_GENERIC_ERROR);
    } finally {
      setPending(false);
    }
  }

  if (authenticated) {
    return <p className="mt-8 text-slate-300">Taking you to your workspace…</p>;
  }

  return (
    <form onSubmit={handleSubmit} className="mt-8 space-y-5">
      <div>
        <label htmlFor="signup-email" className="mb-2 block text-sm font-medium text-slate-200">
          Email
        </label>
        <input
          id="signup-email"
          name="email"
          type="email"
          autoComplete="email"
          required
          value={email}
          onChange={(event) => setEmail(event.target.value)}
          disabled={pending}
          className="w-full rounded-lg border border-slate-700 bg-slate-900 px-4 py-2.5 text-white placeholder:text-slate-500 focus:border-emerald-400 focus:outline-none disabled:opacity-60"
          placeholder="you@example.com"
        />
      </div>
      <div>
        <label
          htmlFor="signup-password"
          className="mb-2 block text-sm font-medium text-slate-200"
        >
          Password
        </label>
        <input
          id="signup-password"
          name="password"
          type="password"
          autoComplete="new-password"
          required
          minLength={8}
          value={password}
          onChange={(event) => setPassword(event.target.value)}
          disabled={pending}
          className="w-full rounded-lg border border-slate-700 bg-slate-900 px-4 py-2.5 text-white placeholder:text-slate-500 focus:border-emerald-400 focus:outline-none disabled:opacity-60"
          placeholder="••••••••"
        />
      </div>
      {error ? (
        <p role="alert" className="text-sm text-red-400">
          {error}
        </p>
      ) : null}
      {message ? (
        <p role="status" className="text-sm text-emerald-300">
          {message}
        </p>
      ) : null}
      <button
        type="submit"
        disabled={pending}
        className="w-full rounded-lg bg-emerald-500 px-4 py-2.5 font-semibold text-slate-950 transition hover:bg-emerald-400 disabled:opacity-60"
      >
        {pending ? "Creating account…" : "Create account"}
      </button>
      <p className="text-sm text-slate-400">
        Already have an account?{" "}
        <Link href="/login" className="font-semibold text-emerald-400 hover:text-emerald-300">
          Sign in
        </Link>
      </p>
    </form>
  );
}
