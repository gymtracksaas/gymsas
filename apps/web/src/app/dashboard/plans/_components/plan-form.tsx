"use client";

import { useActionState } from "react";
import { useFormStatus } from "react-dom";

import { FORM_SUBMIT_CLASS } from "@/components/actions";
import type { MembershipPlan } from "../contracts";
import type { PlanFormAction } from "../actions";

const INPUT_CLASS = "mt-1.5 w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2.5 text-base text-white focus:border-emerald-400 focus:outline-none focus-visible:ring-2 focus-visible:ring-emerald-300 disabled:opacity-60 sm:text-sm";

function SubmitButton({ editing }: { editing: boolean }) {
  const { pending } = useFormStatus();
  return <button className={FORM_SUBMIT_CLASS} disabled={pending} type="submit">{pending ? "Saving…" : editing ? "Save plan" : "Create plan"}</button>;
}

export function PlanForm({ action, organizationId, plan }: { action: PlanFormAction; organizationId: string; plan?: MembershipPlan }) {
  const [state, formAction] = useActionState(action, { message: null });
  return (
    <form action={formAction} className="space-y-5">
      <input name="organizationId" type="hidden" value={organizationId} />
      {plan ? <input name="planId" type="hidden" value={plan.id} /> : null}
      <div>
        <label className="block text-sm font-medium text-slate-200" htmlFor="name">Plan name</label>
        <input className={INPUT_CLASS} defaultValue={plan?.name ?? ""} id="name" maxLength={150} name="name" required />
      </div>
      <div>
        <label className="block text-sm font-medium text-slate-200" htmlFor="description">Description</label>
        <textarea className={INPUT_CLASS} defaultValue={plan?.description ?? ""} id="description" maxLength={2000} name="description" rows={3} />
      </div>
      <div className="grid gap-5 sm:grid-cols-2">
        <div>
          <label className="block text-sm font-medium text-slate-200" htmlFor="durationMonths">Duration (months)</label>
          <input className={INPUT_CLASS} defaultValue={plan?.durationMonths ?? 1} id="durationMonths" max="2147483647" min="1" name="durationMonths" required step="1" type="number" />
        </div>
        <div>
          <label className="block text-sm font-medium text-slate-200" htmlFor="price">Price</label>
          <input aria-describedby="price-help" autoComplete="off" className={INPUT_CLASS} defaultValue={plan?.price ?? ""} id="price" inputMode="decimal" maxLength={13} name="price" pattern="(?:0|[1-9][0-9]{0,9})\.[0-9]{2}" placeholder="300.00" required />
          <p className="mt-1 text-xs text-slate-400" id="price-help">Enter an exact amount with two decimal places. No rounding is applied.</p>
        </div>
      </div>
      <div className="grid gap-5 sm:grid-cols-2">
        <div>
          <label className="block text-sm font-medium text-slate-200" htmlFor="currency">Currency</label>
          <input autoComplete="off" className={INPUT_CLASS} defaultValue={plan?.currency ?? "MAD"} id="currency" maxLength={3} minLength={3} name="currency" pattern="[A-Z]{3}" required />
        </div>
        <div>
          <label className="block text-sm font-medium text-slate-200" htmlFor="isActive">Status</label>
          <select className={INPUT_CLASS} defaultValue={plan?.isActive === false ? "false" : "true"} id="isActive" name="isActive">
            <option value="true">Active</option>
            <option value="false">Inactive</option>
          </select>
        </div>
      </div>
      {state.message ? <p aria-live="polite" className="rounded-lg border border-rose-800 bg-rose-950/50 px-4 py-3 text-sm text-rose-100" role="alert">{state.message}</p> : null}
      <SubmitButton editing={Boolean(plan)} />
    </form>
  );
}
