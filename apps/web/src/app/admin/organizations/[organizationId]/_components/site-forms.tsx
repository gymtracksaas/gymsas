"use client";

import { useActionState } from "react";

import { Button } from "@/components/ui/button";
import { createSiteAction, updateSiteAction } from "../../../actions";
import { initialAdminActionState } from "../../../action-state";
import { ActionError, buttonClass, ghostButtonClass, inputClass, labelClass, submitKeepingEntries, TimezoneField } from "./form-controls";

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
      onSubmit={submitKeepingEntries(action)}
      className="grid gap-3 rounded-xl border border-border bg-card p-4 sm:grid-cols-[minmax(0,1fr)_minmax(0,1fr)_auto] sm:items-end"
    >
      <ActionError message={state.error} />
      <label className={labelClass}>
        Site name
        <input className={inputClass} name="name" required maxLength={150} />
      </label>
      <TimezoneField state={state} placeholder={defaultTimezone}>
        Timezone{" "}
        <span className="font-normal text-muted-foreground">
          (blank uses {defaultTimezone})
        </span>
      </TimezoneField>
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
  const update = updateSiteAction.bind(null, organizationId, site.id, site.timezone);
  const [state, action, pending] = useActionState(update, initialAdminActionState);
  return (
    <form
      action={action}
      onSubmit={submitKeepingEntries(action)}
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
      <TimezoneField state={state} required defaultValue={site.timezone}>
        Timezone
      </TimezoneField>
      <Button variant="unstyled" className={ghostButtonClass} type="submit" disabled={pending}>
        {pending ? "Saving…" : "Save"}
      </Button>
    </form>
  );
}
