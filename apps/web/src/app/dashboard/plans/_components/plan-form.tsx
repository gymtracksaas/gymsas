"use client";

import { Button } from "@/components/ui/button";
import { NativeSelect } from "@/components/ui/select";
import { useActionState, useState } from "react";
import { useFormStatus } from "react-dom";

import { FORM_SUBMIT_CLASS } from "@/components/actions";
import { formatMad } from "@/lib/format";
import { MAX_PLAN_FORM_DURATION_MONTHS, PLAN_FORM_CURRENCY, parsePlanPrice, planPriceMessage, type MembershipPlan } from "../contracts";
import type { PlanFormAction } from "../actions";
import { useInvalidatingAction } from "@/lib/view-data/view-data-context";
import { useSurroundingUnsavedChanges } from "@/components/unsaved-changes";

const INPUT_CLASS = "mt-1.5 w-full rounded-lg border border-border bg-background px-3 py-2.5 text-base text-foreground focus:border-primary focus:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-60 sm:text-sm";

function SubmitButton({ editing, disabled }: { editing: boolean; disabled: boolean }) {
  const { pending } = useFormStatus();
  return <Button variant="unstyled" className={FORM_SUBMIT_CLASS} disabled={pending || disabled} type="submit">{pending ? "Saving…" : editing ? "Save plan" : "Create plan"}</Button>;
}

export function PlanForm({ action, organizationId, plan }: { action: PlanFormAction; organizationId: string; plan?: MembershipPlan }) {
  const invalidatingAction = useInvalidatingAction(action, "plan-changed");
  const [state, formAction] = useActionState(invalidatingAction, { message: null });
  const [price, setPrice] = useState(plan?.price ?? "");
  const track = useSurroundingUnsavedChanges()?.track;
  const parsedPrice = parsePlanPrice(price);
  const priceError = price.trim() && !parsedPrice.ok ? planPriceMessage(parsedPrice.reason) : null;
  const pricePreview = parsedPrice.ok ? formatMad(parsedPrice.price.replace(".", "")) : null;
  return (
    <form
      ref={track}
      action={formAction}
      className="space-y-5"
      onSubmit={(event) => {
        if (!parsedPrice.ok) event.preventDefault();
      }}
    >
      <input name="organizationId" type="hidden" value={organizationId} />
      {plan ? <input name="planId" type="hidden" value={plan.id} /> : null}
      <div>
        <label className="block text-sm font-medium text-foreground" htmlFor="name">Plan name</label>
        <input className={INPUT_CLASS} defaultValue={plan?.name ?? ""} id="name" maxLength={150} name="name" required />
      </div>
      <div>
        <label className="block text-sm font-medium text-foreground" htmlFor="description">Description</label>
        <textarea className={INPUT_CLASS} defaultValue={plan?.description ?? ""} id="description" maxLength={2000} name="description" rows={3} />
      </div>
      <div className="grid gap-5 sm:grid-cols-2">
        <div>
          <label className="block text-sm font-medium text-foreground" htmlFor="durationMonths">Duration (months)</label>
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
          <p className="mt-1 text-xs text-muted-foreground" id="duration-help">Maximum: 2 years.</p>
        </div>
        <div>
          <label className="block text-sm font-medium text-foreground" htmlFor="price">Price</label>
          <input
            aria-describedby="price-help"
            aria-invalid={priceError ? true : undefined}
            autoComplete="off"
            className={INPUT_CLASS}
            id="price"
            inputMode="decimal"
            name="price"
            onChange={({ currentTarget }) => setPrice(currentTarget.value)}
            placeholder="300 or 300,00"
            required
            value={price}
          />
          <p aria-live="polite" className="mt-1 text-xs text-muted-foreground" id="price-help">
            {priceError
              ? <span className="text-danger-foreground">{priceError}</span>
              : pricePreview
                ? <>Amount to confirm: <strong>{pricePreview}</strong></>
                : "Use a comma or a dot for decimals, for example 300,00."}
          </p>
        </div>
      </div>
      <div className="grid gap-5 sm:grid-cols-2">
        <div>
          <label className="block text-sm font-medium text-foreground" htmlFor="currency">Currency</label>
          <input className={INPUT_CLASS} id="currency" readOnly value={PLAN_FORM_CURRENCY} />
        </div>
        <div>
          <label className="block text-sm font-medium text-foreground" htmlFor="isActive">Status</label>
          <NativeSelect className={INPUT_CLASS} defaultValue={plan?.isActive === false ? "false" : "true"} id="isActive" name="isActive">
            <option value="true">Active</option>
            <option value="false">Inactive</option>
          </NativeSelect>
        </div>
      </div>
      {state.message ? <p aria-live="polite" className="rounded-lg border border-danger-border bg-danger/50 px-4 py-3 text-sm text-danger-foreground" role="alert">{state.message}</p> : null}
      <SubmitButton disabled={!parsedPrice.ok} editing={Boolean(plan)} />
    </form>
  );
}
