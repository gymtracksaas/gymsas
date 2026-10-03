"use client";

import { useEffect, useSyncExternalStore } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";

import {
  readPendingInvitationSnapshot,
  subscribePendingInvitation,
} from "@/lib/invitations/pending-invitation-browser";
import { decideStartRoute, type StartRoutingContext } from "@/lib/auth/start-routing";

/**
 * Server snapshot: pending invitation state is browser-only, so during hydration
 * the answer is genuinely unknown. Deciding on it would mean routing on data the
 * server does not have, so `"unknown"` renders a neutral placeholder and the
 * navigation effect does nothing until the real snapshot arrives.
 */
function getServerSnapshot(): "unknown" {
  return "unknown";
}

/**
 * Client half of `/start`.
 *
 * The decision needs two facts that live in different runtimes: the server-side
 * access context (passed in as props) and the browser-only pending invitation
 * (subscribed to here). Pending invitation wins, because an unaccepted
 * invitation is time-sensitive and is the whole point of the flow.
 *
 * `useSyncExternalStore` is what makes the split honest: the store lives outside
 * React, and its presence changes are pushed in, so no state is written from an
 * effect and nothing routes on the pre-hydration snapshot.
 *
 * Redirects use `router.replace`, so `/start` adds no history entry and Back
 * cannot walk a user through a chain of internal redirects.
 *
 * `/admin` is deliberately only a destination: Admin Lite UI belongs to GYM-32
 * and does not exist on this branch. No Admin page, form, or guard is
 * implemented here.
 */
export default function StartRouter({ context }: { context: StartRoutingContext }) {
  const router = useRouter();
  const pending = useSyncExternalStore(
    subscribePendingInvitation,
    readPendingInvitationSnapshot,
    getServerSnapshot,
  );

  const known = pending !== "unknown";
  const decision = known
    ? decideStartRoute({ context, hasPendingInvitation: pending === "present" })
    : null;

  useEffect(() => {
    switch (decision) {
      case "invite":
        router.replace("/invite");
        break;
      case "admin":
        router.replace("/admin");
        break;
      case "dashboard":
        router.replace("/dashboard");
        break;
      case "no-access":
        router.replace("/no-access");
        break;
      case "login":
        router.replace("/login");
        break;
      default:
        // null (not hydrated yet) | "chooser" | "unavailable" | "forbidden"
        // render in place.
        break;
    }
  }, [decision, router]);

  if (decision === null) {
    return <p className="mt-6 leading-relaxed text-slate-300">One moment…</p>;
  }

  if (decision === "unavailable") {
    return (
      <section className="mt-6">
        <h2 className="text-lg font-semibold">We could not load your workspaces</h2>
        <p className="mt-3 leading-relaxed text-slate-300">
          The Gymtrack service could not be reached. This says nothing about your
          access — please try again in a moment.
        </p>
        <div className="mt-6 flex flex-wrap gap-4">
          <Link
            href="/start"
            className="rounded-lg bg-emerald-500 px-5 py-2.5 text-sm font-semibold text-slate-950 transition hover:bg-emerald-400"
          >
            Try again
          </Link>
          <form method="POST" action="/logout">
            <button
              type="submit"
              className="rounded-lg border border-slate-700 px-5 py-2.5 text-sm font-semibold text-slate-200 transition hover:bg-slate-500"
            >
              Log out
            </button>
          </form>
        </div>
      </section>
    );
  }

  if (decision === "forbidden") {
    return (
      <section className="mt-6">
        <h2 className="text-lg font-semibold">Access denied</h2>
        <p className="mt-3 leading-relaxed text-slate-300">
          The Gymtrack service refused this request. If you believe this is a
          mistake, contact your organization owner.
        </p>
        <div className="mt-6">
          <Link
            href="/no-access"
            className="rounded-lg border border-slate-700 px-5 py-2.5 text-sm font-semibold text-slate-200 transition hover:bg-slate-500"
          >
            Continue
          </Link>
        </div>
      </section>
    );
  }

  // Platform Admin with staff organizations: an explicit chooser rather than a
  // silent default, so the landing workspace is always a deliberate choice.
  if (decision === "chooser") {
    return (
      <section className="mt-6">
        <h2 className="text-lg font-semibold">Choose a workspace</h2>
        <p className="mt-3 leading-relaxed text-slate-300">
          Your account has both administrative and organization access.
        </p>
        <div className="mt-6 flex flex-wrap gap-4">
          <Link
            href="/admin"
            className="rounded-lg bg-emerald-500 px-5 py-2.5 text-sm font-semibold text-slate-950 transition hover:bg-emerald-400"
          >
            Admin workspace
          </Link>
          <Link
            href="/dashboard"
            className="rounded-lg border border-slate-700 px-5 py-2.5 text-sm font-semibold text-slate-200 transition hover:bg-slate-500"
          >
            Staff workspace
          </Link>
        </div>
      </section>
    );
  }

  // Every remaining destination navigates; this placeholder is only seen for the
  // frame between the decision and the navigation completing.
  return <p className="mt-6 leading-relaxed text-slate-300">One moment…</p>;
}
