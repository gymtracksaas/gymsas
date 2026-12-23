"use client";

import { useActionState, useState } from "react";

import { Button } from "@/components/ui/button";
import { createSiteAction, updateSiteAction } from "../../../actions";
import { initialAdminActionState } from "../../../action-state";
import { ActionError, buttonClass, ghostButtonClass, inputClass, labelClass, AdminTimeZoneField, submitKeepingEntries } from "./form-controls";

export function CreateSiteForm({
  organizationId,
  defaultTimezone,
}: {
  organizationId: string;
  defaultTimezone: string;
}) {
  const create = createSiteAction.bind(null, organizationId);
  const [state, action, pending] = useActionState(create, initialAdminActionState);
  const [attempt, setAttempt] = useState(0);


  return (
    <form
      action={action}
      onSubmit={submitKeepingEntries(action, () => setAttempt((count) => count + 1))}
      className="grid gap-3 rounded-xl border border-border bg-card p-4 sm:grid-cols-[minmax(0,1fr)_minmax(0,1fr)_auto] sm:items-start"
    >
      <div className="sm:col-span-3">
        <ActionError message={state.error} attempt={attempt} />
      </div>
      <label className={labelClass}>
        Site name
        <input className={inputClass} name="name" required maxLength={150} />
      </label>
      <AdminTimeZoneField
        defaultValue={defaultTimezone}
        disabled={pending}
        error={state.timezoneError}
        errorKey={attempt}
        required
        state={state}
      />
      <Button variant="unstyled" className={`${buttonClass} sm:mt-6`} type="submit" disabled={pending}>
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
  const update = updateSiteAction.bind(null, organizationId, site.id, site.timezone);
  const [state, action, pending] = useActionState(update, initialAdminActionState);
  const [attempt, setAttempt] = useState(0);


  return (
    <form
      action={action}
      onSubmit={submitKeepingEntries(action, () => setAttempt((count) => count + 1))}
      className="grid flex-1 gap-3 sm:grid-cols-[minmax(0,1fr)_minmax(0,1fr)_auto] sm:items-start"
    >
      <div className="sm:col-span-3">
        <ActionError message={state.error} attempt={attempt} />
      </div>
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
      <AdminTimeZoneField
        defaultValue={site.timezone}
        disabled={pending}
        error={state.timezoneError}
        errorKey={attempt}
        required
        state={state}
      />
      <Button variant="unstyled" className={`${ghostButtonClass} sm:mt-6`} type="submit" disabled={pending}>
        {pending ? "Saving…" : "Save"}
      </Button>
    </form>
  );
}
