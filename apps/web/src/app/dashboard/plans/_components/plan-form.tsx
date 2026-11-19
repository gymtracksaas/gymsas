"use client";

import { useActionState } from "react";
import { useFormStatus } from "react-dom";

import { FORM_SUBMIT_CLASS } from "@/components/actions";
import { MAX_PLAN_FORM_DURATION_MONTHS, PLAN_FORM_CURRENCY, PLAN_PRICE_INPUT_PATTERN, type MembershipPlan } from "../contracts";
import type { PlanFormAction } from "../actions";

const INPUT_CLASS = "mt-1.5 w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2.5 text-base text-white focus:border-emerald-400 focus:outline-none focus-visible:ring-2 focus-visible:ring-emerald-300 disabled:opacity-60 sm:text-sm";
const INVALID_PRICE_CHARACTER = /[^0-9.]/;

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
          <input
            aria-describedby="duration-help"
            className={INPUT_CLASS}
            defaultValue={plan?.durationMonths ?? 1}
            id="durationMonths"
            max={MAX_PLAN_FORM_DURATION_MONTHS}
            min="1"
            name="durationMonths"
            onInput={({ currentTarget }) => {
              if (currentTarget.valueAsNumber > MAX_PLAN_FORM_DURATION_MONTHS) {
                currentTarget.value = String(MAX_PLAN_FORM_DURATION_MONTHS);
              }
            }}
            required
            step="1"
            type="number"
          />
          <p className="mt-1 text-xs text-slate-400" id="duration-help">Maximum: 2 years.</p>
        </div>
        <div>
          <label className="block text-sm font-medium text-slate-200" htmlFor="price">Price</label>
          <input
            autoComplete="off"
            className={INPUT_CLASS}
            defaultValue={plan?.price ?? ""}
            id="price"
            inputMode="decimal"
            name="price"
            onInput={({ currentTarget }) => {
              if (INVALID_PRICE_CHARACTER.test(currentTarget.value)) {
                currentTarget.value = currentTarget.value.replace(/[^0-9.]/g, "");
              }
            }}
            onPaste={(event) => {
              if (INVALID_PRICE_CHARACTER.test(event.clipboardData.getData("text"))) event.preventDefault();
            }}
            pattern={PLAN_PRICE_INPUT_PATTERN}
            placeholder="300"
            required
          />
        </div>
      </div>
      <div className="grid gap-5 sm:grid-cols-2">
        <div>
          <label className="block text-sm font-medium text-slate-200" htmlFor="currency">Currency</label>
          <input className={INPUT_CLASS} id="currency" readOnly value={PLAN_FORM_CURRENCY} />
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
