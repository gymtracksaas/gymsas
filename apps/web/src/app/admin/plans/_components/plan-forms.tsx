"use client";

import { useActionState, useRef, useState } from "react";

import { Button } from "@/components/ui/button";
import type { GymtrackPlan } from "@/lib/api/admin-subscriptions";
import { AdminBadge } from "../../_components/admin-badge";
import { formatMad, formatMemberLimit, formatMonths } from "../../_components/subscription-text";
import {
  ActionError, buttonClass, ghostButtonClass, inputClass, labelClass, submitKeepingEntries,
} from "../../organizations/[organizationId]/_components/form-controls";
import { createGymtrackPlanAction, updateGymtrackPlanAction, type SubscriptionActionState } from "../../subscription-actions";

const INITIAL = { error: null, saved: 0 };

function PlanFields({ plan }: { plan?: GymtrackPlan }) {
  return (
    <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
      <label className={labelClass}>
        Plan name
        <input className={inputClass} name="name" required maxLength={80} defaultValue={plan?.name} />
      </label>
      <label className={labelClass}>
        Price (MAD)
        <input className={inputClass} name="price" required inputMode="decimal" maxLength={9}
          defaultValue={plan && (plan.priceMinor / 100).toFixed(2)} />
      </label>
      <label className={labelClass}>
        Duration (months)
        <input className={inputClass} name="durationMonths" type="number" required min={1} max={60} defaultValue={plan?.durationMonths ?? 1} />
      </label>
      <label className={labelClass}>
        Member limit
        <input className={inputClass} name="memberLimit" type="number" required min={1} max={1_000_000} defaultValue={plan?.memberLimit} />
      </label>
    </div>
  );
}

export function CreatePlanForm() {
  const [state, action, pending] = useActionState(createGymtrackPlanAction, INITIAL);
  const [attempt, setAttempt] = useState(0);
  return (
    <form action={action} onSubmit={submitKeepingEntries(action, () => setAttempt((count) => count + 1))} className="mt-4 space-y-4">
      <ActionError message={state.error} attempt={attempt} />
      <PlanFields key={state.saved} />
      <Button variant="unstyled" className={buttonClass} type="submit" disabled={pending}>
        {pending ? "Creating…" : "Create plan"}
      </Button>
      <p role="status" className="text-sm text-muted-foreground">{state.saved > 0 && !pending && !state.error ? "Plan created." : null}</p>
    </form>
  );
}

function EditPlanForm({ plan, onClose }: { plan: GymtrackPlan; onClose: () => void }) {
  const [state, action, pending] = useActionState(async (previous: SubscriptionActionState, formData: FormData) => {
    const next = await updateGymtrackPlanAction(plan.id, previous, formData);
    if (next.error === null) onClose();
    return next;
  }, INITIAL);
  const [attempt, setAttempt] = useState(0);
  return (
    <form action={action} onSubmit={submitKeepingEntries(action, () => setAttempt((count) => count + 1))} className="mt-4 space-y-4">
      <ActionError message={state.error} attempt={attempt} />
      <PlanFields plan={plan} />
      <label className="flex min-h-11 items-center gap-2 text-sm">
        <input type="checkbox" name="active" defaultChecked={plan.active} className="size-4" />
        Can be given to gyms
      </label>
      <div className="flex flex-wrap gap-2">
        <Button variant="unstyled" className={buttonClass} type="submit" disabled={pending}>{pending ? "Saving…" : "Save plan"}</Button>
        <Button variant="unstyled" className={ghostButtonClass} type="button" disabled={pending} onClick={onClose}>Cancel</Button>
      </div>
    </form>
  );
}

export function PlanCard({ plan }: { plan: GymtrackPlan }) {
  const [editing, setEditing] = useState(false);
  const toggle = useRef<HTMLButtonElement>(null);
  const close = () => {
    setEditing(false);
    toggle.current?.focus();
  };
  return (
    <div className="rounded-2xl border border-border bg-card p-5">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <h3 className="break-words font-semibold">{plan.name}</h3>
          <p className="mt-1 text-sm text-muted-foreground">
            {formatMad(plan.priceMinor)} · {formatMonths(plan.durationMonths)} · {formatMemberLimit(plan.memberLimit)}
          </p>
        </div>
        <div className="flex items-center gap-3">
          <AdminBadge tone={plan.active ? "positive" : "neutral"}>{plan.active ? "Offered" : "Not offered"}</AdminBadge>
          <Button variant="unstyled" className={ghostButtonClass} type="button" ref={toggle} aria-label={`Edit ${plan.name}`}
            aria-expanded={editing} onClick={() => setEditing(!editing)}>
            Edit
          </Button>
        </div>
      </div>
      {editing ? <EditPlanForm plan={plan} onClose={close} /> : null}
    </div>
  );
}
