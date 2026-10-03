"use client";

import { useActionState, useEffect, useRef, useState } from "react";
import type { RefObject } from "react";

import {
  buildOwnerInvitationLink,
  formatInvitationExpiry,
} from "@/lib/api/admin-invitation-link";
import {
  createOrganizationAction,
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
  "mt-1 w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-white placeholder:text-slate-500 focus:border-emerald-400 focus:outline-none";
const labelClass = "block text-sm font-medium text-slate-200";
const buttonClass =
  "rounded-lg bg-emerald-500 px-4 py-2 font-semibold text-slate-950 transition hover:bg-emerald-400 disabled:cursor-wait disabled:opacity-60";
const ghostButtonClass =
  "rounded-lg border border-slate-600 px-4 py-2 font-semibold text-white transition hover:border-slate-400 disabled:cursor-wait disabled:opacity-60";

const dangerButtonClass =
  "rounded-lg border border-rose-700 px-4 py-2 font-semibold text-rose-200 transition hover:bg-rose-950 disabled:cursor-wait disabled:opacity-60";

function ActionError({ message }: { message: string | null }) {
  if (!message) return null;
  return (
    <p
      role="alert"
      className="rounded-lg border border-rose-800 bg-rose-950/60 px-3 py-2 text-sm text-rose-200"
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
 * sentence of consequence. The rose color is a redundant cue only.
 */
function useDestructiveConfirmation() {
  const [confirming, setConfirming] = useState(false);
  const confirmRef = useRef<HTMLButtonElement | null>(null);
  const triggerRef = useRef<HTMLButtonElement | null>(null);

  useEffect(() => {
    if (confirming) confirmRef.current?.focus();
  }, [confirming]);

  return {
    confirming,
    confirmRef,
    triggerRef,
    request: () => setConfirming(true),
    cancel: () => {
      setConfirming(false);
      triggerRef.current?.focus();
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
      className="space-y-2 rounded-lg border border-rose-800 bg-rose-950/40 p-3"
    >
      <p className="text-sm font-semibold text-rose-100">{title}</p>
      <p className="text-sm text-slate-200">{consequence}</p>
      <div className="flex flex-wrap items-center gap-2">
        <button
          className={confirmButtonClass}
          disabled={pending}
          ref={confirmRef}
          type="submit"
        >
          {pending ? "Working…" : confirmLabel}
        </button>
        <button
          className={ghostButtonClass}
          disabled={pending}
          onClick={onCancel}
          ref={triggerRef}
          type="button"
        >
          Cancel
        </button>
      </div>
    </div>
  );
}

export function CreateOrganizationForm() {
  const [state, action, pending] = useActionState(
    createOrganizationAction,
    initialAdminActionState,
  );
  return (
    <form action={action} className="space-y-5">
      <ActionError message={state.error} />
      <label className={labelClass}>
        Organization name
        <input className={inputClass} name="name" required maxLength={150} />
      </label>
      <label className={labelClass}>
        Slug
        <input
          className={inputClass}
          name="slug"
          required
          maxLength={100}
          pattern="[a-z0-9]+(?:-[a-z0-9]+)*"
          aria-describedby="organization-slug-help"
        />
        <span id="organization-slug-help" className="mt-1 block text-xs text-slate-400">
          Lowercase letters, numbers, and single hyphens. It cannot be changed
          later.
        </span>
      </label>
      <div className="grid gap-5 sm:grid-cols-2">
        <label className={labelClass}>
          Contact phone{" "}
          <span className="font-normal text-slate-400">(optional)</span>
          <input className={inputClass} name="phone" type="tel" maxLength={30} />
        </label>
        <label className={labelClass}>
          Contact email{" "}
          <span className="font-normal text-slate-400">(optional)</span>
          <input className={inputClass} name="email" type="email" maxLength={255} />
        </label>
      </div>
      <label className={labelClass}>
        Timezone
        <input
          className={inputClass}
          name="timezone"
          required
          defaultValue="Africa/Casablanca"
          maxLength={50}
          aria-describedby="organization-timezone-help"
        />
        <span
          id="organization-timezone-help"
          className="mt-1 block text-xs text-slate-400"
        >
          IANA timezone name, for example Africa/Casablanca. New sites inherit
          it.
        </span>
      </label>
      <p className="text-sm text-slate-400">
        Currency is set by Gymtrack (MAD). A new organization starts in
        provisioning and becomes active only once it has a site and exactly one
        active Owner.
      </p>
      <button className={buttonClass} type="submit" disabled={pending}>
        {pending ? "Creating…" : "Create organization"}
      </button>
    </form>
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
          <span className="font-normal text-slate-400">(clear to remove)</span>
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
          <span className="font-normal text-slate-400">(clear to remove)</span>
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
      <button className={buttonClass} type="submit" disabled={pending}>
        {pending ? "Saving…" : "Save organization details"}
      </button>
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
      className="grid gap-3 rounded-xl border border-slate-800 bg-slate-900 p-4 sm:grid-cols-[minmax(0,1fr)_minmax(0,1fr)_auto] sm:items-end"
    >
      <ActionError message={state.error} />
      <label className={labelClass}>
        Site name
        <input className={inputClass} name="name" required maxLength={150} />
      </label>
      <label className={labelClass}>
        Timezone{" "}
        <span className="font-normal text-slate-400">
          (blank uses {defaultTimezone})
        </span>
        <input
          className={inputClass}
          name="timezone"
          maxLength={50}
          placeholder={defaultTimezone}
        />
      </label>
      <button className={buttonClass} type="submit" disabled={pending}>
        {pending ? "Adding…" : "Add site"}
      </button>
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
      <button className={ghostButtonClass} type="submit" disabled={pending}>
        {pending ? "Saving…" : "Save"}
      </button>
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
        <button className={buttonClass} type="submit" disabled={pending || disabled}>
          {pending ? "Saving…" : "Activate organization"}
        </button>
      ) : confirming ? (
        <ConfirmationPrompt
          confirmButtonClass={dangerButtonClass}
          confirmLabel="Confirm suspend"
          confirmRef={confirmRef}
          consequence="Suspending closes access for every member of this organization. Gymtrack keeps the data and the Owner membership, and the organization can only be activated again from provisioning or suspended."
          onCancel={confirmation.cancel}
          pending={pending}
          title="Confirm suspend organization"
          triggerRef={triggerRef}
        />
      ) : (
        <button
          className={dangerButtonClass}
          onClick={confirmation.request}
          ref={triggerRef}
          type="button"
        >
          Suspend organization
        </button>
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
          confirmButtonClass="rounded-lg border border-rose-700 px-3 py-1.5 text-sm font-semibold text-rose-200 transition hover:bg-rose-950 disabled:cursor-wait disabled:opacity-60"
          confirmLabel="Confirm revoke"
          confirmRef={confirmRef}
          consequence="The pending invitation stops working immediately and its one-time link can no longer be used. Issue a replacement if the Owner still needs one."
          onCancel={confirmation.cancel}
          pending={pending}
          title="Confirm revoke invitation"
          triggerRef={triggerRef}
        />
      ) : (
        <button
          className="rounded-lg border border-rose-700 px-3 py-1.5 text-sm font-semibold text-rose-200 transition hover:bg-rose-950 disabled:cursor-wait disabled:opacity-60"
          onClick={confirmation.request}
          ref={triggerRef}
          type="button"
        >
          Revoke invitation
        </button>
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
        <p className="text-sm text-amber-200" id="owner-invitation-replacement-note">
          <strong className="font-semibold">Replacing stops the current
          invitation from working.</strong> Issuing this invitation revokes the
          pending one immediately and its one-time link will no longer let the
          Owner in. Copy the new link right away; it is not emailed and not shown
          again.
        </p>
      ) : (
        <p className="text-sm text-slate-400" id="owner-invitation-note">
          Gymtrack shows the one-time link for you to copy. Email delivery is
          not automatic.
        </p>
      )}
      <button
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
      </button>
      {alreadyAccepted ? (
        <p className="text-sm text-slate-300">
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
      <div className="space-y-2 rounded-lg border border-emerald-800 bg-emerald-950/50 p-4">
        <p className="font-semibold text-emerald-200">
          Invitation issued for {invitation.targetEmail}
        </p>
        <p className="text-sm text-slate-300">
          The one-time link is no longer displayed. Gymtrack will not show it
          again — revoke the invitation and issue a replacement if it is lost.
        </p>
        <button
          className="rounded-lg border border-emerald-700 px-3 py-2 text-sm font-semibold text-emerald-100 hover:bg-emerald-900"
          type="button"
          onClick={() => setHidden(false)}
        >
          Show this link again
        </button>
      </div>
    );
  }

  return (
    <div
      className="space-y-2 rounded-lg border border-emerald-800 bg-emerald-950/50 p-4"
      role="status"
    >
      <p className="font-semibold text-emerald-200">
        Invitation issued for {invitation.targetEmail}
      </p>
      <p className="text-sm text-slate-300">
        Copy this link now. It is shown once and expires {expiryLabel}.
      </p>
      <button
        className="rounded-lg border border-emerald-700 px-3 py-2 text-sm font-semibold text-emerald-100 hover:bg-emerald-900"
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
      </button>
      {copied ? (
        <p className="text-sm text-emerald-200" aria-live="polite">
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
      <p className="text-xs text-slate-400">
        Treat this link like a password: it carries the one-time invitation
        token. Do not post it publicly.
      </p>
      <button
        className="text-xs font-semibold text-slate-300 underline hover:text-white"
        type="button"
        onClick={() => {
          setHidden(true);
          setCopied(false);
          setManualLink(null);
          setLinkError(null);
        }}
      >
        Hide this link
      </button>
    </div>
  );
}
