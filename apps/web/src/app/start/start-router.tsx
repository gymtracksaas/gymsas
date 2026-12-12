"use client";

import { useEffect, useSyncExternalStore } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { Building2, ChevronRight, ShieldCheck } from "lucide-react";

import {
  readPendingInvitationSnapshot,
  subscribePendingInvitation,
} from "@/lib/invitations/pending-invitation-browser";
import { decideStartRoute, staffWorkspacePath, type StartRoutingContext } from "@/lib/auth/start-routing";
import { StateCardView } from "@/components/state-card";
import { linkAction, serviceProblemState, type StateCard } from "@/lib/ui/presentation";
import { chooserIntro, workspaceChoices } from "@/lib/ui/workspace";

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
 * `decideStartRoute` is the routing authority and is untouched. Only what each
 * outcome looks like changed: an explicit two-card workspace chooser for an
 * account that is both a Platform Admin and staff, and clearly separated
 * service-problem, denied and no-access states.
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
        router.replace(staffWorkspacePath(context));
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
  }, [decision, router, context]);

  if (decision === null) {
    return <WaitingCard />;
  }

  if (decision === "unavailable") {
    // An infrastructure failure. Never an access decision, and never "no access".
    const state: StateCard = {
      ...serviceProblemState(
        "workspaces",
        "We could not load your workspaces",
        "The Gymtrack service could not be reached. This says nothing about your access — please try again in a moment.",
      ),
      actions: [linkAction("/start", "Try again", "primary")],
      logout: "secondary",
    };
    return (
      <StateCardView headingId="start-state" headingLevel={2} live state={state} />
    );
  }

  if (decision === "forbidden") {
    return (
      <StateCardView
        headingId="start-state"
        live
        state={{
          status: "Access denied",
          tone: "critical",
          title: "Gymtrack refused this request",
          description:
            "The Gymtrack service explicitly refused this request, so no workspace data was loaded. If you believe this is a mistake, contact your organization owner.",
          actions: [linkAction("/no-access", "See what this means", "primary")],
          logout: "secondary",
        }}
      />
    );
  }

  // Platform Admin with staff organizations: an explicit chooser rather than a
  // silent default, so the landing workspace is always a deliberate choice.
  if (decision === "chooser") {
    const choices = workspaceChoices(context);
    return (
      <section aria-labelledby="workspace-chooser">
        <h2
          className="text-lg font-semibold tracking-tight text-balance"
          id="workspace-chooser"
        >
          Choose a workspace
        </h2>
        <p className="mt-3 text-[15px] leading-relaxed text-muted-foreground">
          {chooserIntro(context)}
        </p>
        <div className="mt-6 grid gap-4 sm:grid-cols-2">
          {choices.map((choice) => {
            const ChoiceIcon = choice.id === "admin" ? ShieldCheck : Building2;
            return (
              <Link
                key={choice.id}
                className="group flex flex-col rounded-2xl border border-border bg-card p-5 transition-colors hover:border-foreground/20 hover:bg-muted/40 focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background focus-visible:outline-none"
                href={choice.href}
                prefetch={false}
              >
                <span className="flex items-start gap-3">
                  <span className="grid size-10 shrink-0 place-items-center rounded-xl border border-border bg-muted text-primary">
                    <ChoiceIcon aria-hidden="true" className="size-5" />
                  </span>
                  <span className="min-w-0 text-lg font-semibold tracking-tight text-foreground">
                    {choice.title}
                  </span>
                </span>
                <span className="mt-3 text-sm leading-relaxed text-muted-foreground">
                  {choice.description}
                </span>
                <span className="mt-auto flex items-center justify-between gap-3 pt-5">
                  <span className="text-sm font-semibold text-primary">
                    Open {choice.title.toLowerCase()}
                  </span>
                  <ChevronRight
                    aria-hidden="true"
                    className="size-4 shrink-0 text-muted-foreground transition-transform group-hover:translate-x-0.5 group-hover:text-primary"
                  />
                </span>
              </Link>
            );
          })}
        </div>
      </section>
    );
  }

  // Every remaining destination navigates; this placeholder is only seen for the
  // frame between the decision and the navigation completing.
  return <WaitingCard />;
}

function WaitingCard() {
  return (
    <StateCardView
      headingId="start-waiting"
      live
      state={{
        status: "Checking",
        tone: "neutral",
        title: "One moment…",
        description: "Gymtrack is confirming which workspace this account can open.",
        actions: [],
      }}
    />
  );
}
