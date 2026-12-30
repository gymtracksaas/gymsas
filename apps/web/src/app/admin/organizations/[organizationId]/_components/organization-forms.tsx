"use client";

import { useActionState, useState } from "react";

import { Button } from "@/components/ui/button";
import { setOrganizationLifecycleAction, updateOrganizationAction } from "../../../actions";
import { initialAdminActionState } from "../../../action-state";
import { ActionError, buttonClass, ConfirmationPrompt, dangerButtonClass, inputClass, labelClass, AdminTimeZoneField, submitKeepingEntries, useDestructiveConfirmation } from "./form-controls";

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
  const update = updateOrganizationAction.bind(null, organization.id, organization.timezone);
  const [state, action, pending] = useActionState(update, initialAdminActionState);
  const [attempt, setAttempt] = useState(0);


  return (
    <form action={action} onSubmit={submitKeepingEntries(action, () => setAttempt((count) => count + 1))} className="space-y-4">
      <ActionError message={state.error} attempt={attempt} />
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
      <div className="grid gap-4 sm:grid-cols-2 sm:items-end">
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
        <AdminTimeZoneField
          defaultValue={organization.timezone}
          disabled={pending}
          error={state.timezoneError}
          errorKey={attempt}
          required
          state={state}
        />
      </div>
      <Button variant="unstyled" className={buttonClass} type="submit" disabled={pending}>
        {pending ? "Saving…" : "Save organization details"}
      </Button>
    </form>
  );
}

export function LifecycleCommandForm({
  organizationId,
  organizationName,
  command,
  status,
  suspension = null,
  disabled = false,
}: {
  organizationId: string;
  organizationName: string;
  command: "activate" | "suspend";
  status: "provisioning" | "active" | "suspended";
  suspension?: {
    readonly reason: string | null;
    readonly suspendedAt: string;
    readonly suspendedBy: string | null;
  } | null;
  disabled?: boolean;
}) {
  const run = setOrganizationLifecycleAction.bind(null, organizationId, command);
  const [state, action, pending] = useActionState(run, initialAdminActionState);
  const [attempt, setAttempt] = useState(0);
  const [reason, setReason] = useState("");
  const [note, setNote] = useState("");
  const confirmation = useDestructiveConfirmation();
  const { confirming, confirmRef, reasonRef, triggerRef } = confirmation;
  const isSuspend = command === "suspend";

  return (
    <form action={action} onSubmit={() => setAttempt((count) => count + 1)} className="space-y-3">
      <ActionError message={state.error} attempt={attempt} />
      {!isSuspend ? (
        <>
          {suspension ? (
            <dl className="space-y-1 rounded-lg border border-border bg-background/40 p-3 text-sm">
              <div>
                <dt className="text-xs text-muted-foreground">Reason</dt>
                <dd className="break-words">{suspension.reason ?? "No reason was recorded"}</dd>
              </div>
              <div>
                <dt className="text-xs text-muted-foreground">Suspended at</dt>
                <dd>{suspension.suspendedAt}</dd>
              </div>
              <div>
                <dt className="text-xs text-muted-foreground">Suspended by</dt>
                <dd className="break-all">{suspension.suspendedBy ?? "Unknown"}</dd>
              </div>
            </dl>
          ) : null}
          <label className={labelClass}>
            Activation note (optional, private, our team only)
            <textarea
              className={inputClass}
              disabled={pending}
              maxLength={500}
              name="note"
              onChange={(event) => setNote(event.target.value)}
              rows={2}
              value={note}
            />
          </label>
          <Button variant="unstyled" className={buttonClass} type="submit" disabled={pending || disabled}>
            {pending ? "Saving…" : status === "suspended" ? "Reactivate gym" : "Activate organization"}
          </Button>
        </>
      ) : confirming ? (
        <ConfirmationPrompt
          confirmButtonClass={dangerButtonClass}
          confirmLabel="Confirm suspend"
          confirmRef={confirmRef}
          consequence="Suspending restricts operational access for this organization. Owners retain limited read access, while Managers cannot use operational sites. Gymtrack keeps the organization data and the Owner membership."
          onCancel={confirmation.cancel}
          pending={pending}
          title={`Suspend ${organizationName}?`}
        >
          <p className="text-sm text-foreground">
            Registrations, payments, edits, imports and automatic archive stop.
          </p>
          <p className="text-sm text-foreground">
            Reading, the owner's data export and subscription dates continue.
          </p>
          <label className={labelClass}>
            Reason (private, our team only)
            <textarea
              className={inputClass}
              maxLength={500}
              name="reason"
              onChange={(event) => setReason(event.target.value)}
              ref={reasonRef}
              required
              rows={3}
              value={reason}
            />
          </label>
        </ConfirmationPrompt>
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
