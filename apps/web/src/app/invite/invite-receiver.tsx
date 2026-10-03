"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";

import {
  captureInvitationFromLocation,
  clearPendingInvitation,
  readPendingInvitation,
} from "@/lib/invitations/pending-invitation-browser";
import { requestInvitationAccept, requestInvitationResolve } from "@/lib/invitations/client-bridge";
import {
  acceptInvitationDisposition,
  inviteScreenStateFor,
  inviteScreenStateForAccept,
  invitationSummaryLines,
  resolveInvitationDisposition,
  type InviteScreenState,
} from "@/lib/invitations/outcome";

/**
 * Client half of `/invite`.
 *
 * Capture order is load-bearing (see `@/lib/invitations/fragment`):
 * capture fragment → strip fragment → persist → only then touch the network.
 * This component runs `captureInvitationFromLocation()` before its first
 * resolve call, so a `resolve` POST can never precede the `replaceState`.
 *
 * All invitation data rendered here comes from the NestJS API through the
 * server bridge. The raw token is only ever read from browser storage and sent
 * in a request body; it is never rendered, never placed in the URL, and never
 * placed in React server props.
 */
export default function InviteReceiver() {
  const router = useRouter();
  const [screen, setScreen] = useState<InviteScreenState>({ state: "loading" });
  const [accepting, setAccepting] = useState(false);

  useEffect(() => {
    // Steps 1–5 of the capture order happen synchronously here: parse, shape
    // check, strip the fragment, persist. Only then does anything touch the
    // network, and no state is written from the effect body itself.
    const capture = captureInvitationFromLocation();
    let active = true;

    const settle = (state: InviteScreenState) => {
      if (active) setScreen(state);
    };
    // Every state transition is deferred out of the effect body: a synchronous
    // setState during an effect causes a cascading render, and an effect body
    // is meant to synchronise with an external system, not to set state.
    const defer = (state: InviteScreenState) => {
      void Promise.resolve().then(() => settle(state));
    };

    const pending = readPendingInvitation();
    if (pending.status !== "pending") {
      // A fragment we could not use and no saved invitation: terminal, but say
      // nothing about why beyond "not valid".
      defer({ state: capture.status === "rejected" ? "invalid-invitation" : "no-invitation" });
    } else {
      void requestInvitationResolve(pending.invitation.token)
        .then((result) => {
          // Only a terminal API verdict destroys the pending token.
          if (resolveInvitationDisposition(result) === "clear") clearPendingInvitation();
          settle(inviteScreenStateFor(result));
        })
        .catch(() => {
          // The relay normalizes its own failures; this is a last-resort guard so
          // the screen can never be left showing "checking…" indefinitely.
          defer({ state: "unavailable" });
        });
    }

    return () => {
      active = false;
    };
  }, []);

  async function handleAccept() {
    const pending = readPendingInvitation();
    if (pending.status !== "pending" || accepting) return;

    setAccepting(true);
    try {
      const result = await requestInvitationAccept(pending.invitation.token);
      if (result.status === "accepted") {
        // The invitation is consumed server-side; drop the browser copy first,
        // then re-enter through /start so the new membership is picked up.
        clearPendingInvitation();
        router.replace("/start");
        router.refresh();
        return;
      }
      if (acceptInvitationDisposition(result) === "clear") clearPendingInvitation();
      setScreen(inviteScreenStateForAccept(result.status));
    } finally {
      setAccepting(false);
    }
  }

  if (screen.state === "loading") {
    return <p className="mt-6 leading-relaxed text-slate-300">Checking your invitation…</p>;
  }

  if (screen.state === "no-invitation") {
    return (
      <section className="mt-6">
        <p className="leading-relaxed text-slate-300">
          There is no pending invitation in this browser. Open the invitation link
          you were sent, or sign in with the account it was addressed to.
        </p>
        <div className="mt-6 flex flex-wrap gap-4">
          <Link
            href="/login"
            className="rounded-lg bg-emerald-500 px-5 py-2.5 text-sm font-semibold text-slate-950 transition hover:bg-emerald-400"
          >
            Sign in
          </Link>
          <Link
            href="/"
            className="rounded-lg border border-slate-700 px-5 py-2.5 text-sm font-semibold text-slate-200 transition hover:bg-slate-500"
          >
            Back to home
          </Link>
        </div>
      </section>
    );
  }

  if (screen.state === "invalid-invitation") {
    return (
      <section className="mt-6">
        <h2 className="text-lg font-semibold">This invitation is no longer valid</h2>
        <p className="mt-3 leading-relaxed text-slate-300">
          It may have expired, been replaced, revoked, or already been used. Ask
          the organization owner to issue a new invitation.
        </p>
        <div className="mt-6 flex flex-wrap gap-4">
          <Link
            href="/login"
            className="rounded-lg border border-slate-700 px-5 py-2.5 text-sm font-semibold text-slate-200 transition hover:bg-slate-500"
          >
            Sign in
          </Link>
        </div>
      </section>
    );
  }

  if (screen.state === "sign-in-required") {
    return (
      <section className="mt-6">
        <h2 className="text-lg font-semibold">Sign in to accept this invitation</h2>
        <p className="mt-3 leading-relaxed text-slate-300">
          Your invitation is saved in this browser. Sign in with the address the
          invitation was sent to — or create that account if you do not have it
          yet — and you will come straight back here.
        </p>
        <div className="mt-6 flex flex-wrap gap-4">
          <Link
            href="/login"
            className="rounded-lg bg-emerald-500 px-5 py-2.5 text-sm font-semibold text-slate-950 transition hover:bg-emerald-400"
          >
            Sign in
          </Link>
          <Link
            href="/signup"
            className="rounded-lg border border-slate-700 px-5 py-2.5 text-sm font-semibold text-slate-200 transition hover:bg-slate-500"
          >
            Create account
          </Link>
        </div>
      </section>
    );
  }

  if (screen.state === "confirmation-required") {
    return (
      <section className="mt-6">
        <h2 className="text-lg font-semibold">Confirm your email first</h2>
        <p className="mt-3 leading-relaxed text-slate-300">
          Confirm your account email, then return to this page to accept the
          invitation. Your invitation is saved in this browser.
        </p>
      </section>
    );
  }

  if (screen.state === "unavailable") {
    return (
      <section className="mt-6">
        <h2 className="text-lg font-semibold">Invitation check is unavailable</h2>
        <p className="mt-3 leading-relaxed text-slate-300">
          We could not reach the Gymtrack service. Your invitation is saved and has
          not been rejected — please try again in a moment.
        </p>
        <RetryButton />
      </section>
    );
  }

  if (screen.state === "failed") {
    return (
      <section className="mt-6">
        <h2 className="text-lg font-semibold">We could not process this invitation</h2>
        <p className="mt-3 leading-relaxed text-slate-300">
          Something went wrong on our side. Your invitation is saved and has not
          been rejected — please try again.
        </p>
        <RetryButton />
      </section>
    );
  }

  const invitation = screen.invitation;
  return (
    <section className="mt-6">
      <h2 className="text-lg font-semibold">You have been invited</h2>
      <dl className="mt-4 space-y-2 text-sm">
        {invitationSummaryLines(invitation).map((line) => (
          <div key={line} className="flex flex-col">
            <dt className="sr-only">{line}</dt>
            <dd className="leading-relaxed text-slate-300">{line}</dd>
          </div>
        ))}
      </dl>
      <button
        type="button"
        onClick={handleAccept}
        disabled={accepting}
        className="mt-6 w-full rounded-lg bg-emerald-500 px-4 py-2.5 font-semibold text-slate-950 transition hover:bg-emerald-400 disabled:opacity-60"
      >
        {accepting ? "Accepting…" : "Accept invitation"}
      </button>
    </section>
  );
}

function RetryButton() {
  return (
    <button
      type="button"
      onClick={() => window.location.reload()}
      className="mt-6 rounded-lg border border-slate-700 px-5 py-2.5 text-sm font-semibold text-slate-200 transition hover:bg-slate-500"
    >
      Try again
    </button>
  );
}
