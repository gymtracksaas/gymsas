"use client";

import { Button } from "@/components/ui/button";
import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { Check, Loader2, RotateCw } from "lucide-react";

import { ActionLink, ActionRow, PRIMARY_ACTION_CLASS, SECONDARY_ACTION_CLASS } from "@/components/actions";
import { StateCardView } from "@/components/state-card";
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
import { inviteViewFor, type InviteAction, type InvitationDetail } from "@/lib/ui/invite";
import type { StateCard } from "@/lib/ui/presentation";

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
 *
 * Presentation only: the state machine still lives in `@/lib/invitations`, and
 * each state is described once in `@/lib/ui/invite`. In particular a temporary
 * "unavailable" renders as a retryable service problem and never as an expired
 * or revoked invitation.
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
      defer(
        capture.status === "rejected" && !capture.capture.captured && capture.capture.reason === "storage-unavailable"
          ? { state: "storage-unavailable" }
          : { state: capture.status === "rejected" ? "invalid-invitation" : "no-invitation" },
      );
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

  // The only invitation facts on screen are the backend-derived summary lines.
  const invitation = screen.state === "ready" ? screen.invitation : null;
  const view = inviteViewFor(screen, invitation ? invitationSummaryLines(invitation) : []);

  const card: StateCard = {
    status: view.status,
    tone: view.tone,
    title: view.heading,
    description: view.description,
    ...(view.steps ? { steps: view.steps } : {}),
    actions: [],
  };

  return (
    <StateCardView headingId="invite-state" live={view.kind !== "loading"} state={card}>
      {view.details ? <InvitationDetails details={view.details} /> : null}
      <InviteActions actions={view.actions} accepting={accepting} onAccept={handleAccept} />
    </StateCardView>
  );
}

/**
 * Invitation facts as a definition list. Only what the API returned is shown, and
 * the raw token is not among it.
 */
function InvitationDetails({ details }: { details: readonly InvitationDetail[] }) {
  if (!details.length) return null;
  return (
    <dl className="mt-5 divide-y divide-border overflow-hidden rounded-xl border border-border bg-secondary/40">
      {details.map((detail) => (
        <div
          key={detail.label}
          className="flex flex-col gap-1 px-4 py-3 sm:flex-row sm:items-baseline sm:gap-4"
        >
          <dt className="text-xs font-semibold uppercase tracking-wide text-muted-foreground sm:w-40 sm:shrink-0">
            {detail.label}
          </dt>
          <dd className="break-words text-sm font-medium text-foreground">{detail.value}</dd>
        </div>
      ))}
    </dl>
  );
}

function InviteActions({
  actions,
  accepting,
  onAccept,
}: {
  actions: readonly InviteAction[];
  accepting: boolean;
  onAccept: () => void;
}) {
  if (!actions.length) return null;
  return (
    <ActionRow>
      {actions.map((action) => {
        if (action.kind === "link") {
          return (
            <ActionLink
              key={`link-${action.href}`}
              emphasis={action.emphasis}
              href={action.href}
            >
              {action.label}
            </ActionLink>
          );
        }
        if (action.kind === "retry") {
          return (
            <Button variant="unstyled"
              key={`retry-${action.label}`}
              className={`${SECONDARY_ACTION_CLASS} gap-2`}
              type="button"
              onClick={() => window.location.reload()}
            >
              <RotateCw aria-hidden="true" className="size-4 shrink-0" />
              {action.label}
            </Button>
          );
        }
        return (
          <Button variant="unstyled"
            key="accept"
            aria-busy={accepting}
            className={`${PRIMARY_ACTION_CLASS} gap-2`}
            disabled={accepting}
            type="button"
            onClick={onAccept}
          >
            {accepting ? (
              <Loader2
                aria-hidden="true"
                className="size-4 shrink-0 animate-spin motion-reduce:animate-none"
              />
            ) : (
              <Check aria-hidden="true" className="size-4 shrink-0" />
            )}
            {accepting ? action.pendingLabel : action.label}
          </Button>
        );
      })}
    </ActionRow>
  );
}
