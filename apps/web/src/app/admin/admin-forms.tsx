"use client";

import { Button } from "@/components/ui/button";
import { useActionState, useEffect, useRef, useState } from "react";
import type { RefObject } from "react";

import {
  buildOwnerInvitationLink,
  formatInvitationExpiry,
} from "@/lib/api/admin-invitation-link";
import {
  createSiteAction,
  issueOwnerInvitationAction,
  revokeOwnerInvitationAction,
  setOrganizationLifecycleAction,
  updateOrganizationAction,
  updateSiteAction,
} from "./actions";
import { initialAdminActionState } from "./action-state";
import type { IssuedOwnerInvitation } from "./action-state";

/**
 * Admin Lite forms (GYM-32). Client Components only because they consume
 * `useActionState`.
 *
 * Client-side shape checks are UX only: the Gymtrack API re-validates every
 * field and stays the authoritative business boundary. No business rule and no
 * security rule is reproduced here.
 */

const inputClass =
  "mt-1 w-full rounded-lg border border-border bg-background px-3 py-2 text-foreground placeholder:text-muted-foreground focus:border-primary focus:outline-none";
const labelClass = "block text-sm font-medium text-foreground";
const buttonClass =
  "rounded-lg bg-primary px-4 py-2 font-semibold text-primary-foreground transition hover:bg-primary/90 disabled:cursor-wait disabled:opacity-60";
const ghostButtonClass =
  "rounded-lg border border-border px-4 py-2 font-semibold text-foreground transition hover:border-border disabled:cursor-wait disabled:opacity-60";

const dangerButtonClass =
  "rounded-lg border border-danger-border px-4 py-2 font-semibold text-danger-foreground transition hover:bg-danger disabled:cursor-wait disabled:opacity-60";

/**
 * The consequence sentence of a revealed destructive confirmation.
 *
 * Only one confirmation is ever open at a time (each form owns its own state and
 * the prompt replaces its trigger in place), so one shared id is unambiguous and
 * lets the confirm button point at it with `aria-describedby`. The effect is that
 * a screen reader announces "Confirm revoke, button, The pending invitation stops
 * working immediately…" — the consequence is read *with* the control, before it
 * is activated, rather than being nearby text the user has to go and find.
 */
const DESTRUCTIVE_CONSEQUENCE_ID = "destructive-confirmation-consequence";

function ActionError({ message }: { message: string | null }) {
  if (!message) return null;
  return (
    <p
      role="alert"
      className="rounded-lg border border-danger-border bg-danger/60 px-3 py-2 text-sm text-danger-foreground"
    >
      {message}
    </p>
  );
}

/**
 * Two-step confirmation for irreversible Admin commands (GYM-32, G4).
 *
 * Chosen over `<dialog>` and over any dialog library because it needs no
 * dependency, no portal, no backdrop and no focus trap: revealing the
 * confirmation inline keeps the page's single logical tab order, so Tab moves
 * on to the next control in document order instead of being pinned inside a
 * modal that a screen-reader user then has to escape.
 *
 * Keyboard behaviour:
 *   - step 1 is a real `<button type="button">`, so it is Tab-reachable and
 *     activates on Enter/Space without submitting the surrounding form;
 *   - opening the prompt moves focus to the confirm button, so a keyboard user
 *     is never left hunting for controls that just appeared;
 *   - Cancel restores focus to the button that opened the prompt.
 *
 * Intent is always stated in words — "Confirm revoke", "Confirm suspend" plus a
 * sentence of consequence. The confirm button is `aria-describedby` that sentence,
 * so a screen reader reads the consequence together with the control, before it is
 * activated. The rose color is a redundant cue only.
 */
function useDestructiveConfirmation() {
  const [confirming, setConfirming] = useState(false);
  const confirmRef = useRef<HTMLButtonElement | null>(null);
  const triggerRef = useRef<HTMLButtonElement | null>(null);
  /**
   * Set by `cancel`, consumed by the effect below.
   *
   * Cancelling cannot focus the trigger from inside the handler: the trigger
   * button is unmounted while the prompt is open, so when `cancel` runs
   * `triggerRef` still points at the Cancel button that is about to be removed,
   * and the trigger that replaces it is a different DOM node that does not exist
   * yet. Measured in a browser, that inline focus landed on nothing, React then
   * removed the Cancel button, and focus fell all the way to `<body>` — so
   * cancelling dumped a keyboard user at the top of the page. Recording the
   * intent here and acting on it in the effect defers the focus to the commit in
   * which the trigger is actually mounted.
   */
  const restoreFocusRef = useRef(false);

  useEffect(() => {
    if (confirming) {
      confirmRef.current?.focus();
      return;
    }
    if (!restoreFocusRef.current) return;
    restoreFocusRef.current = false;
    triggerRef.current?.focus();
  }, [confirming]);

  return {
    confirming,
    confirmRef,
    triggerRef,
    request: () => setConfirming(true),
    cancel: () => {
      restoreFocusRef.current = true;
      setConfirming(false);
    },
  };
}

/**
 * The revealed confirmation region. Rendered *in place of* the destructive
 * button, so the submit button only exists after the first deliberate click.
 */
function ConfirmationPrompt({
  title,
  consequence,
  confirmLabel,
  confirmButtonClass,
  pending,
  confirmRef,
  triggerRef,
  onCancel,
}: {
  title: string;
  consequence: string;
  confirmLabel: string;
  confirmButtonClass: string;
  pending: boolean;
  confirmRef: RefObject<HTMLButtonElement | null>;
  triggerRef: RefObject<HTMLButtonElement | null>;
  onCancel: () => void;
}) {
  return (
    <div
      role="group"
      aria-label={title}
      className="space-y-2 rounded-lg border border-danger-border bg-danger/40 p-3"
    >
      <p className="text-sm font-semibold text-danger-foreground">{title}</p>
      <p className="text-sm text-foreground" id={DESTRUCTIVE_CONSEQUENCE_ID}>
        {consequence}
      </p>
      <div className="flex flex-wrap items-center gap-2">
        <Button variant="unstyled"
          aria-describedby={DESTRUCTIVE_CONSEQUENCE_ID}
          className={confirmButtonClass}
          disabled={pending}
          ref={confirmRef}
          type="submit"
        >
          {pending ? "Working…" : confirmLabel}
        </Button>
        <Button variant="unstyled"
          className={ghostButtonClass}
          disabled={pending}
          onClick={onCancel}
          ref={triggerRef}
          type="button"
        >
          Cancel
        </Button>
      </div>
    </div>
  );
}

export function UpdateOrganizationForm({
  organization,
}: {
  organization: {
    readonly id: string;
    readonly name: string;
    readonly slug: string;
    readonly phone: string | null;
    readonly email: string | null;
    readonly currency: string;
    readonly timezone: string;
  };
}) {
  const update = updateOrganizationAction.bind(null, organization.id);
  const [state, action, pending] = useActionState(update, initialAdminActionState);
  return (
    <form action={action} className="space-y-4">
      <ActionError message={state.error} />
      <label className={labelClass}>
        Organization name
        <input
          className={inputClass}
          name="name"
          required
          maxLength={150}
          defaultValue={organization.name}
        />
      </label>
      <div className="grid gap-4 sm:grid-cols-2">
        <label className={labelClass}>
          Contact phone{" "}
          <span className="font-normal text-muted-foreground">(clear to remove)</span>
          <input
            className={inputClass}
            name="phone"
            type="tel"
            maxLength={30}
            defaultValue={organization.phone ?? ""}
          />
        </label>
        <label className={labelClass}>
          Contact email{" "}
          <span className="font-normal text-muted-foreground">(clear to remove)</span>
          <input
            className={inputClass}
            name="email"
            type="email"
            maxLength={255}
            defaultValue={organization.email ?? ""}
          />
        </label>
        <label className={labelClass}>
          Currency
          <input
            className={inputClass}
            name="currency"
            required
            maxLength={3}
            pattern="[A-Z]{3}"
            defaultValue={organization.currency}
          />
        </label>
        <label className={labelClass}>
          Timezone
          <input
            className={inputClass}
            name="timezone"
            required
            maxLength={50}
            defaultValue={organization.timezone}
          />
        </label>
      </div>
      <Button variant="unstyled" className={buttonClass} type="submit" disabled={pending}>
        {pending ? "Saving…" : "Save organization details"}
      </Button>
    </form>
  );
}

export function CreateSiteForm({
  organizationId,
  defaultTimezone,
}: {
  organizationId: string;
  defaultTimezone: string;
}) {
  const create = createSiteAction.bind(null, organizationId);
  const [state, action, pending] = useActionState(create, initialAdminActionState);
  return (
    <form
      action={action}
      className="grid gap-3 rounded-xl border border-border bg-card p-4 sm:grid-cols-[minmax(0,1fr)_minmax(0,1fr)_auto] sm:items-end"
    >
      <ActionError message={state.error} />
      <label className={labelClass}>
        Site name
        <input className={inputClass} name="name" required maxLength={150} />
      </label>
      <label className={labelClass}>
        Timezone{" "}
        <span className="font-normal text-muted-foreground">
          (blank uses {defaultTimezone})
        </span>
        <input
          className={inputClass}
          name="timezone"
          maxLength={50}
          placeholder={defaultTimezone}
        />
      </label>
      <Button variant="unstyled" className={buttonClass} type="submit" disabled={pending}>
        {pending ? "Adding…" : "Add site"}
      </Button>
    </form>
  );
}

export function UpdateSiteForm({
  organizationId,
  site,
}: {
  organizationId: string;
  site: { readonly id: string; readonly name: string; readonly timezone: string };
}) {
  const update = updateSiteAction.bind(null, organizationId, site.id);
  const [state, action, pending] = useActionState(update, initialAdminActionState);
  return (
    <form
      action={action}
      className="grid flex-1 gap-3 sm:grid-cols-[minmax(0,1fr)_minmax(0,1fr)_auto] sm:items-end"
    >
      <ActionError message={state.error} />
      <label className={labelClass}>
        Site name
        <input
          className={inputClass}
          name="name"
          required
          maxLength={150}
          defaultValue={site.name}
        />
      </label>
      <label className={labelClass}>
        Timezone
        <input
          className={inputClass}
          name="timezone"
          required
          maxLength={50}
          defaultValue={site.timezone}
        />
      </label>
      <Button variant="unstyled" className={ghostButtonClass} type="submit" disabled={pending}>
        {pending ? "Saving…" : "Save"}
      </Button>
    </form>
  );
}

export function LifecycleCommandForm({
  organizationId,
  command,
  disabled = false,
}: {
  organizationId: string;
  command: "activate" | "suspend";
  disabled?: boolean;
}) {
  const run = setOrganizationLifecycleAction.bind(null, organizationId, command);
  const [state, action, pending] = useActionState(run, initialAdminActionState);
  const confirmation = useDestructiveConfirmation();
  const { confirming, confirmRef, triggerRef } = confirmation;
  const isSuspend = command === "suspend";
  return (
    <form action={action} className="space-y-3">
      <ActionError message={state.error} />
      {/* Activation is reversible and additive, so it stays a single step. */}
      {!isSuspend ? (
        <Button variant="unstyled" className={buttonClass} type="submit" disabled={pending || disabled}>
          {pending ? "Saving…" : "Activate organization"}
        </Button>
      ) : confirming ? (
        <ConfirmationPrompt
          confirmButtonClass={dangerButtonClass}
          confirmLabel="Confirm suspend"
          confirmRef={confirmRef}
          consequence="Suspending restricts operational access for this organization. Owners retain limited read access, while Managers cannot use operational sites. Gymtrack keeps the organization data and the Owner membership."
          onCancel={confirmation.cancel}
          pending={pending}
          title="Confirm suspend organization"
          triggerRef={triggerRef}
        />
      ) : (
        <Button variant="unstyled"
          className={dangerButtonClass}
          onClick={confirmation.request}
          ref={triggerRef}
          type="button"
        >
          Suspend organization
        </Button>
      )}
    </form>
  );
}

export function RevokeOwnerInvitationForm({
  organizationId,
  invitationId,
}: {
  organizationId: string;
  invitationId: string;
}) {
  const revoke = revokeOwnerInvitationAction.bind(null, organizationId, invitationId);
  const [state, action, pending] = useActionState(revoke, initialAdminActionState);
  const confirmation = useDestructiveConfirmation();
  const { confirming, confirmRef, triggerRef } = confirmation;
  return (
    <form action={action} className="space-y-2">
      <ActionError message={state.error} />
      {confirming ? (
        <ConfirmationPrompt
          confirmButtonClass="rounded-lg border border-danger-border px-3 py-1.5 text-sm font-semibold text-danger-foreground transition hover:bg-danger disabled:cursor-wait disabled:opacity-60"
          confirmLabel="Confirm revoke"
          confirmRef={confirmRef}
          consequence="The pending invitation stops working immediately and its link can no longer be used. Issue a replacement if the Owner still needs one."
          onCancel={confirmation.cancel}
          pending={pending}
          title="Confirm revoke invitation"
          triggerRef={triggerRef}
        />
      ) : (
        <Button variant="unstyled"
          className="rounded-lg border border-danger-border px-3 py-1.5 text-sm font-semibold text-danger-foreground transition hover:bg-danger disabled:cursor-wait disabled:opacity-60"
          onClick={confirmation.request}
          ref={triggerRef}
          type="button"
        >
          Revoke invitation
        </Button>
      )}
    </form>
  );
}

export function OwnerInvitationForm({
  organizationId,
  hasActiveOwner,
  hasPendingInvitation,
  organizationIsProvisioning,
}: {
  organizationId: string;
  hasActiveOwner: boolean;
  hasPendingInvitation: boolean;
  organizationIsProvisioning: boolean;
}) {
  const issue = issueOwnerInvitationAction.bind(null, organizationId);
  const [state, action, pending] = useActionState(issue, initialAdminActionState);
  const alreadyAccepted = hasActiveOwner || !organizationIsProvisioning;

  return (
    <form action={action} className="space-y-4">
      <ActionError message={state.error} />
      <label className={labelClass}>
        Owner email
        <input className={inputClass} name="email" required type="email" maxLength={255} />
      </label>
      {hasPendingInvitation ? (
        <p className="text-sm text-warning-foreground" id="owner-invitation-replacement-note">
          <strong className="font-semibold">Replacing stops the current
          invitation from working.</strong> Issuing this invitation revokes the
          pending one immediately and its link will no longer let the
          Owner in. Copy the new link before you leave this page; it is not
          emailed, and Gymtrack cannot recover the raw link afterwards.
        </p>
      ) : (
        <p className="text-sm text-muted-foreground" id="owner-invitation-note">
          Gymtrack shows the invitation link for you to copy. Email delivery is
          not automatic.
        </p>
      )}
      <Button variant="unstyled"
        aria-describedby={
          hasPendingInvitation
            ? "owner-invitation-replacement-note"
            : "owner-invitation-note"
        }
        className={buttonClass}
        type="submit"
        disabled={pending}
      >
        {pending
          ? "Issuing…"
          : hasPendingInvitation
            ? "Replace Owner invitation"
            : "Issue Owner invitation"}
      </Button>
      {alreadyAccepted ? (
        <p className="text-sm text-foreground/80">
          {hasActiveOwner
            ? "An active Owner is already assigned. Gymtrack will reject another first-Owner invitation."
            : "This organization is no longer provisioning, so Gymtrack will reject a first-Owner invitation."}
        </p>
      ) : null}
      {state.issuedInvitation ? (
        <OwnerInvitationResult invitation={state.issuedInvitation} />
      ) : null}
    </form>
  );
}

/**
 * The one-time manual link panel.
 *
 * Rules enforced here:
 *  - the link is built from `window.location.origin` and the `#token=` fragment
 *    only, never a query string and never a server URL;
 *  - the clipboard is tried first, with a manual-copy fallback;
 *  - the link is never written to storage, never logged, never reported;
 *  - "Hide this link" drops the only remaining reference in this component.
 */
function OwnerInvitationResult({
  invitation,
}: {
  invitation: IssuedOwnerInvitation;
}) {
  const [copied, setCopied] = useState(false);
  const [manualLink, setManualLink] = useState<string | null>(null);
  const [linkError, setLinkError] = useState<string | null>(null);
  const [hidden, setHidden] = useState(false);
  const manualInputRef = useRef<HTMLInputElement | null>(null);
  const expiryLabel = formatInvitationExpiry(invitation.expiresAt);

  useEffect(() => {
    if (manualLink) manualInputRef.current?.select();
  }, [manualLink]);

  if (hidden) {
    return (
      <div className="space-y-2 rounded-lg border border-success-border bg-success/50 p-4">
        <p className="font-semibold text-success-foreground">
          Invitation issued for {invitation.targetEmail}
        </p>
        <p className="text-sm text-foreground/80">
          The invitation link is hidden from view. You can show it again while
          this page remains open. After you leave this page, Gymtrack cannot
          recover the raw link — revoke the invitation and issue a replacement
          if it is lost.
        </p>
        <Button variant="unstyled"
          className="rounded-lg border border-success-border px-3 py-2 text-sm font-semibold text-success-foreground hover:bg-success"
          type="button"
          onClick={() => setHidden(false)}
        >
          Show this link again
        </Button>
      </div>
    );
  }

  return (
    <div
      className="space-y-2 rounded-lg border border-success-border bg-success/50 p-4"
      role="status"
    >
      <p className="font-semibold text-success-foreground">
        Invitation issued for {invitation.targetEmail}
      </p>
      <p className="text-sm text-foreground/80">
        Copy this invitation link before leaving this page. Gymtrack does not
        store the raw link once this page state is gone. It expires{" "}
        {expiryLabel}.
      </p>
      <Button variant="unstyled"
        className="rounded-lg border border-success-border px-3 py-2 text-sm font-semibold text-success-foreground hover:bg-success"
        type="button"
        onClick={async (event) => {
          event.currentTarget.blur();
          setLinkError(null);
          const link = buildOwnerInvitationLink(
            window.location.origin,
            invitation.token,
          );
          if (link === null) {
            setCopied(false);
            setManualLink(null);
            setLinkError(
              "Gymtrack returned an invitation token in an unexpected shape, so no link was built. Revoke this invitation and issue a replacement.",
            );
            return;
          }
          try {
            await navigator.clipboard.writeText(link);
            setCopied(true);
            setManualLink(null);
          } catch {
            setCopied(false);
            setManualLink(link);
          }
        }}
      >
        Copy invitation link
      </Button>
      {copied ? (
        <p className="text-sm text-success-foreground" aria-live="polite">
          Invitation link copied.
        </p>
      ) : null}
      {linkError ? <ActionError message={linkError} /> : null}
      {manualLink ? (
        <label className={labelClass}>
          Copy the link manually
          <input
            ref={manualInputRef}
            className={inputClass}
            readOnly
            value={manualLink}
          />
        </label>
      ) : null}
      <p className="text-xs text-muted-foreground">
        Treat this link like a password: it carries the one-time invitation
        token. Do not post it publicly.
      </p>
      <Button variant="unstyled"
        className="text-xs font-semibold text-foreground/80 underline hover:text-foreground"
        type="button"
        onClick={() => {
          setHidden(true);
          setCopied(false);
          setManualLink(null);
          setLinkError(null);
        }}
      >
        Hide this link
      </Button>
    </div>
  );
}
