/**
 * View model for every state `/invite` can show.
 *
 * `InviteScreenState` (in `@/lib/invitations/outcome`) decides *which* state the
 * visitor is in; this module decides how each one reads. Keeping the two apart
 * matters for two reasons:
 *
 *  - the security boundary stays untouched. The state machine still decides when
 *    the pending token is destroyed, and the only strings about an invitation are
 *    still the backend-derived ones passed in as `details`. Nothing here reads a
 *    token, so a token cannot become a title.
 *  - the states become visually and verbally distinct. In particular a transient
 *    "unavailable" is never dressed as "no longer valid": it keeps the saved
 *    invitation, invites a retry, and is never described as expired, revoked or
 *    used.
 */

import type { InviteScreenState } from "../invitations/outcome.ts";
import { linkAction, type ActionCopy, type ActionEmphasis, type StatusTone } from "./presentation.ts";

export type InviteAction =
  | { readonly kind: "link"; readonly href: string; readonly label: string; readonly emphasis: ActionEmphasis }
  /** In-place acceptance; the button owns its own pending label. */
  | { readonly kind: "accept"; readonly label: string; readonly pendingLabel: string }
  /** Reload in place, which re-runs fragment capture and resolve. */
  | { readonly kind: "retry"; readonly label: string };

export interface InvitationDetail {
  readonly label: string;
  readonly value: string;
}

export interface InviteView {
  readonly kind: InviteScreenState["state"];
  readonly status: string;
  readonly tone: StatusTone;
  readonly heading: string;
  readonly description: string;
  readonly steps?: readonly string[];
  readonly details?: readonly InvitationDetail[];
  readonly actions: readonly InviteAction[];
}

function links(...actions: readonly ActionCopy[]): readonly InviteAction[] {
  return actions.map((action) => ({ kind: "link", ...action }));
}

/**
 * The first colon separates a summary line into the label the screen shows and
 * the value it fills in. Splitting on the FIRST colon keeps an organization name
 * that itself contains a colon intact.
 *
 * A line labelled as a token is dropped unconditionally. The summary builder in
 * `@/lib/invitations/outcome` cannot produce one, so this is a belt-and-braces
 * guard on the last component before the screen: if that ever changed, a token
 * would disappear from the invite screen rather than appear in it.
 */
export function invitationDetails(lines: readonly string[]): InvitationDetail[] {
  const details: InvitationDetail[] = [];
  for (const line of lines) {
    const separator = line.indexOf(": ");
    if (separator <= 0) continue;
    const label = line.slice(0, separator);
    if (label.toLowerCase().includes("token")) continue;
    details.push({ label, value: line.slice(separator + 2) });
  }
  return details;
}

/**
 * Human wording for the machine values the API returns, so "owner" and
 * "provisioning" read like the rest of the product. Anything the API reports
 * that is not a known vocabulary value is passed through untouched rather than
 * reinterpreted.
 */
function describeInvitationValue(label: string, value: string): string {
  if (label === "Role") {
    const lowered = value.toLowerCase();
    if (lowered === "owner") return "Owner";
    if (lowered === "manager") return "Manager";
  }
  if (label === "Organization status") {
    const lowered = value.toLowerCase();
    if (lowered === "provisioning") return "Provisioning";
    if (lowered === "active") return "Active";
    if (lowered === "suspended") return "Suspended";
  }
  return value;
}

function invitationDetailsWithLabels(lines: readonly string[]): InvitationDetail[] {
  return invitationDetails(lines).map((detail) => ({
    label: detail.label,
    value: describeInvitationValue(detail.label, detail.value),
  }));
}

/**
 * `summaryLines` are the backend-derived summary lines, passed through unchanged
 * for the resolved state and ignored everywhere else. The only value this module
 * is ever meant to be given is `invitationSummaryLines(invitation)`: no state
 * invents an invitation fact, and none of them can read a token, because the
 * token is not an input to any of them.
 */
export function inviteViewFor(
  state: InviteScreenState,
  summaryLines: readonly string[] = [],
): InviteView {
  switch (state.state) {
    case "loading":
      return {
        kind: "loading",
        status: "Checking",
        tone: "neutral",
        heading: "Checking your invitation",
        description:
          "Reading the invitation saved in this browser and confirming it with Gymtrack.",
        actions: [],
      };

    case "no-invitation":
      return {
        kind: "no-invitation",
        status: "Nothing saved",
        tone: "neutral",
        heading: "No invitation is saved in this browser",
        description:
          "Gymtrack keeps a pending invitation in the browser that opened it, so it cannot be copied from one device to another. Open the invitation link again on this device, or sign in with the account it was addressed to.",
        actions: links(linkAction("/login", "Sign in", "primary"), linkAction("/", "Back to home")),
      };

    case "sign-in-required":
      return {
        kind: "sign-in-required",
        status: "Invitation saved",
        tone: "info",
        heading: "Sign in to accept this invitation",
        description:
          "Your invitation is saved in this browser. Sign in with the address the invitation was sent to — or create that account if you do not have it yet — and you will come straight back here.",
        actions: links(
          linkAction("/login", "Sign in", "primary"),
          linkAction("/invite/account", "Create account"),
        ),
      };

    case "confirmation-required":
      return {
        kind: "confirmation-required",
        status: "Confirmation needed",
        tone: "caution",
        heading: "Confirm your email address first",
        description:
          "Gymtrack could not accept this invitation yet, because the account it was addressed to has not confirmed its email address. The invitation itself is still valid and still saved in this browser.",
        steps: [
          "Open the Gymtrack confirmation email sent to the invited address.",
          "Follow the confirmation link in that email.",
          "Return to this page and accept the invitation.",
        ],
        // No resend endpoint exists, so the honest actions are: re-check once
        // the visitor says they have confirmed, or go sign in.
        actions: [
          { kind: "retry", label: "I have confirmed — check again" },
          ...links(linkAction("/login", "Sign in"), linkAction("/", "Back to home")),
        ],
      };

    case "invalid-invitation":
      return {
        kind: "invalid-invitation",
        status: "Not valid",
        tone: "critical",
        heading: "This invitation is no longer valid",
        description:
          "Gymtrack reports that this invitation cannot be used: it may have expired, been replaced, revoked, or already been used. Nothing about your account has changed.",
        actions: links(
          linkAction("/login", "Sign in"),
          linkAction("/", "Back to home"),
        ),
      };

    case "storage-unavailable":
      return {
        kind: "storage-unavailable",
        status: "Storage unavailable",
        tone: "caution",
        heading: "Browser storage is unavailable",
        description:
          "Gymtrack could not save this invitation in this browser, so it has not been checked or rejected. Allow storage for Gymtrack in this browser, then open the invitation link from your email again on this device to continue.",
        actions: links(linkAction("/", "Back to home")),
      };

    case "unavailable":
      return {
        kind: "unavailable",
        status: "Service problem",
        tone: "caution",
        heading: "Invitation check is unavailable",
        description:
          "Gymtrack could not be reached, so this invitation has not been checked yet. Your invitation is saved and has not been rejected — this is a temporary service problem, not a decision about the invitation.",
        actions: [{ kind: "retry", label: "Try again" }, ...links(linkAction("/login", "Sign in"))],
      };

    case "failed":
      return {
        kind: "failed",
        status: "Could not process",
        tone: "caution",
        heading: "We could not process this invitation",
        description:
          "Gymtrack answered with an unexpected result, so nothing was changed. Your invitation is saved and has not been rejected.",
        actions: [{ kind: "retry", label: "Try again" }, ...links(linkAction("/login", "Sign in"))],
      };

    case "ready": {
      const rows = invitationDetailsWithLabels(summaryLines);
      const organization = rows.find((row) => row.label === "Organization")?.value;
      const role = rows.find((row) => row.label === "Role")?.value;
      return {
        kind: "ready",
        status: "Invitation ready",
        tone: "positive",
        heading: "You have been invited",
        description: organization
          ? `Accept to join ${organization}${role ? ` as ${role}` : ""}. Accepting adds your account to that organization.`
          : "Accept to join the organization that invited you.",
        details: rows,
        actions: [{ kind: "accept", label: "Accept invitation", pendingLabel: "Accepting…" }],
      };
    }
  }
}