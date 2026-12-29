"use client";

import Link from "next/link";
import { useActionState, useRef, useState } from "react";

import { Button } from "@/components/ui/button";
import type { GymSubscription, GymtrackPlan } from "@/lib/api/admin-subscriptions";
import { formatMad, formatMemberLimit, formatMonths } from "../../../_components/subscription-text";
import {
  assignSubscriptionAction, cancelSubscriptionAction, changeSubscriptionEndAction, type SubscriptionActionState,
} from "../../../subscription-actions";
import {
  ActionError, buttonClass, ConfirmationPrompt, dangerButtonClass, ghostButtonClass, inputClass, labelClass,
  submitKeepingEntries, useDestructiveConfirmation,
} from "./form-controls";

const INITIAL = { error: null, saved: 0 };
const checkboxClass = "flex min-h-11 items-center gap-2 text-sm";

function AssignFields({ plans, today, canReplace }: { plans: readonly GymtrackPlan[]; today: string; canReplace: boolean }) {
  const [trial, setTrial] = useState(false);
  return (
    <>
      <div className="grid gap-3 sm:grid-cols-2">
        <label className={`${labelClass} sm:col-span-2`}>
          Plan
          <select className={inputClass} name="planId" required defaultValue="">
            <option value="" disabled>Choose a plan</option>
            {plans.map((plan) => (
              <option key={plan.id} value={plan.id}>
                {`${plan.name} · ${formatMad(plan.priceMinor)} · ${formatMonths(plan.durationMonths)} · ${formatMemberLimit(plan.memberLimit)}`}
              </option>
            ))}
          </select>
        </label>
        <label className={labelClass}>
          Start date
          <input className={inputClass} name="startsOn" type="date" required defaultValue={today} />
        </label>
        <label className={labelClass}>
          {trial ? "End date" : "End date (optional)"}
          <input className={inputClass} name="endsOn" type="date" required={trial} />
        </label>
      </div>
      <p className="text-sm text-muted-foreground">
        Without an end date, the duration of the plan is used. A chosen end date is the first day without the subscription.
      </p>
      <label className={checkboxClass}>
        <input type="checkbox" name="trial" className="size-4" checked={trial} onChange={(event) => setTrial(event.target.checked)} />
        This is a free trial
      </label>
      {canReplace ? (
        <label className={checkboxClass}>
          <input type="checkbox" name="replacesCurrent" className="size-4" />
          End the subscription that is running on the start date
        </label>
      ) : null}
    </>
  );
}

export function AssignSubscriptionForm({ organizationId, plans, today, canReplace }: {
  organizationId: string; plans: readonly GymtrackPlan[]; today: string; canReplace: boolean;
}) {
  const request = useRef<string | null>(null);
  const [state, action, pending] = useActionState(async (previous: SubscriptionActionState, formData: FormData) => {
    request.current ??= crypto.randomUUID();
    formData.set("requestId", request.current);
    const next = await assignSubscriptionAction(organizationId, previous, formData);
    if (next.error === null) request.current = null;
    return next;
  }, INITIAL);
  const [attempt, setAttempt] = useState(0);

  if (plans.length === 0) {
    return (
      <p className="text-sm text-muted-foreground">
        No plan is offered yet. <Link className="font-medium text-primary underline" href="/admin/plans" prefetch={false}>Create a plan</Link> first.
      </p>
    );
  }

  return (
    <form action={action} onChange={() => { request.current = null; }}
      onSubmit={submitKeepingEntries(action, () => setAttempt((count) => count + 1))} className="space-y-3">
      <ActionError message={state.error} attempt={attempt} />
      <AssignFields key={state.saved} plans={plans} today={today} canReplace={canReplace} />
      <Button variant="unstyled" className={buttonClass} type="submit" disabled={pending}>
        {pending ? "Saving…" : "Give this plan"}
      </Button>
      <p role="status" className="text-sm text-muted-foreground">{state.saved > 0 && !pending && !state.error ? "Subscription saved." : null}</p>
    </form>
  );
}

function ChangeEndForm({ organizationId, subscription, endsOn }: {
  organizationId: string; subscription: GymSubscription; endsOn: string;
}) {
  const [state, action, pending] = useActionState(
    changeSubscriptionEndAction.bind(null, organizationId, subscription.id), INITIAL);
  const [attempt, setAttempt] = useState(0);
  return (
    <form action={action} onSubmit={submitKeepingEntries(action, () => setAttempt((count) => count + 1))} className="space-y-2">
      <ActionError message={state.error} attempt={attempt} />
      <div className="flex flex-wrap items-end gap-2">
        {subscription.trial ? (
          <>
            <input type="hidden" name="expectedEndsAt" value={subscription.endsAt ?? ""} />
            <label className={labelClass}>Days (1–30)
              <input className={inputClass} type="number" name="days" min={1} max={30} required />
            </label>
            <label className={labelClass}>Reason
              <input className={inputClass} name="reason" maxLength={300} required />
            </label>
          </>
        ) : (
          <label className={labelClass}>End date (empty for no end)
            <input key={endsOn} className={inputClass} name="endsOn" type="date" defaultValue={endsOn} />
          </label>
        )}
        <Button variant="unstyled" className={ghostButtonClass} type="submit" disabled={pending}
          aria-label={subscription.trial ? "Extend trial" : `Save the end date of ${subscription.planName}`}>
          {pending ? "Saving…" : subscription.trial ? "Extend trial" : "Save end date"}
        </Button>
      </div>
      <p role="status" className="text-sm text-muted-foreground">{state.saved > 0 && !pending && !state.error ? "End date saved." : null}</p>
    </form>
  );
}

function RemoveForm({ organizationId, subscription }: { organizationId: string; subscription: GymSubscription }) {
  const [state, action, pending] = useActionState(
    cancelSubscriptionAction.bind(null, organizationId, subscription.id), INITIAL);
  const confirmation = useDestructiveConfirmation();
  return (
    <form action={action} className="space-y-2">
      <ActionError message={state.error} />
      {confirmation.confirming ? (
        <ConfirmationPrompt title={`Remove ${subscription.planName}`} confirmLabel="Remove" confirmButtonClass={dangerButtonClass}
          consequence="This subscription has not started. It stays in the list as removed." pending={pending}
          confirmRef={confirmation.confirmRef} triggerRef={confirmation.triggerRef} onCancel={confirmation.cancel} />
      ) : (
        <Button variant="unstyled" className={dangerButtonClass} type="button" ref={confirmation.triggerRef} onClick={confirmation.request}
          aria-label={`Remove ${subscription.planName}`}>
          Remove
        </Button>
      )}
    </form>
  );
}

export function SubscriptionControls({ organizationId, subscription, endsOn, started }: {
  organizationId: string; subscription: GymSubscription; endsOn: string; started: boolean;
}) {
  return (
    <div className="mt-3 flex flex-wrap items-end gap-3">
      {!subscription.trial || started ? (
        <ChangeEndForm organizationId={organizationId} subscription={subscription} endsOn={endsOn} />
      ) : null}
      {started ? null : <RemoveForm organizationId={organizationId} subscription={subscription} />}
    </div>
  );
}
