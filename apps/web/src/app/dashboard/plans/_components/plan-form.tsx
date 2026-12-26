"use client";

import { useDialogAction } from "../../_components/form-outcome";

import { Button } from "@/components/ui/button";
import { NativeSelect } from "@/components/ui/select";
import { useActionState, useState } from "react";
import { useFormStatus } from "react-dom";

import { FORM_SUBMIT_CLASS } from "@/components/actions";
import { formatPrice } from "@/lib/format";
import { MAX_PLAN_FORM_DURATION_MONTHS, PLAN_FORM_CURRENCY, parsePlanPrice, planPriceMessage, type MembershipPlan } from "../contracts";
import type { PlanFormAction } from "../actions";
import { useInvalidatingAction } from "@/lib/view-data/view-data-context";
import { useSurroundingUnsavedChanges } from "@/components/unsaved-changes";

const INPUT_CLASS = "mt-1.5 w-full rounded-lg border border-border bg-background px-3 py-2.5 text-base text-foreground focus:border-primary focus:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-60 sm:text-sm";
const FIXED_INPUT_CLASS = "mt-1.5 w-full cursor-not-allowed rounded-lg border border-dashed border-border bg-muted px-3 py-2.5 text-base font-medium text-foreground select-none disabled:opacity-100 sm:text-sm";

function SubmitButton({ editing, disabled }: { editing: boolean; disabled: boolean }) {
  const { pending } = useFormStatus();
  return <Button variant="unstyled" className={FORM_SUBMIT_CLASS} disabled={pending || disabled} type="submit">{pending ? "Enregistrement…" : editing ? "Enregistrer la formule" : "Ajouter la formule"}</Button>;
}

export function PlanForm({ action, organizationId, plan }: { action: PlanFormAction; organizationId: string; plan?: MembershipPlan }) {
  const invalidatingAction = useInvalidatingAction(action, "plan-changed");
  const submitAction = useDialogAction(invalidatingAction, plan ? "Formule mise à jour" : { title: "Formule ajoutée", another: "Ajouter une autre formule", view: "Voir la formule" });
  const [state, formAction, isPending] = useActionState(submitAction, { message: null });
  const [name, setName] = useState(plan?.name ?? "");
  const [description, setDescription] = useState(plan?.description ?? "");
  const [durationMonths, setDurationMonths] = useState(String(plan?.durationMonths ?? 1));
  const [price, setPrice] = useState(plan?.price ?? "");
  const [isActive, setIsActive] = useState(plan?.isActive === false ? "false" : "true");
  const track = useSurroundingUnsavedChanges()?.track;
  const parsedPrice = parsePlanPrice(price);
  const priceError = price.trim() && !parsedPrice.ok ? planPriceMessage(parsedPrice.reason) : null;
  const pricePreview = parsedPrice.ok ? formatPrice(parsedPrice.price) : null;
  return (
    <form
      ref={track}
      action={formAction}
      className="space-y-5"
      onSubmit={(event) => {
        if (!parsedPrice.ok || isPending) event.preventDefault();
      }}
    >
      <input name="organizationId" type="hidden" value={organizationId} />
      {plan ? <input name="planId" type="hidden" value={plan.id} /> : null}
      <div>
        <label className="block text-sm font-medium text-foreground" htmlFor="name">Nom de la formule</label>
        <input
          className={INPUT_CLASS}
          id="name"
          maxLength={150}
          name="name"
          onChange={({ currentTarget }) => setName(currentTarget.value)}
          required
          value={name}
        />
      </div>
      <div>
        <label className="block text-sm font-medium text-foreground" htmlFor="description">Description</label>
        <textarea
          className={INPUT_CLASS}
          id="description"
          maxLength={2000}
          name="description"
          onChange={({ currentTarget }) => setDescription(currentTarget.value)}
          rows={3}
          value={description}
        />
      </div>
      <div className="grid gap-5 sm:grid-cols-2">
        <div>
          <label className="block text-sm font-medium text-foreground" htmlFor="durationMonths">Durée (mois)</label>
          <input
            aria-describedby="duration-help"
            className={INPUT_CLASS}
            id="durationMonths"
            max={MAX_PLAN_FORM_DURATION_MONTHS}
            min="1"
            name="durationMonths"
            onChange={({ currentTarget }) => {
              const nextValue = currentTarget.valueAsNumber > MAX_PLAN_FORM_DURATION_MONTHS
                ? String(MAX_PLAN_FORM_DURATION_MONTHS)
                : currentTarget.value;
              setDurationMonths(nextValue);
            }}
            required
            step="1"
            type="number"
            value={durationMonths}
          />
          <p className="mt-1 text-xs text-muted-foreground" id="duration-help">Maximum : 2 ans.</p>
        </div>
        <div>
          <label className="block text-sm font-medium text-foreground" htmlFor="price">Prix</label>
          <input
            aria-describedby="price-help"
            aria-invalid={priceError ? true : undefined}
            autoComplete="off"
            className={INPUT_CLASS}
            id="price"
            inputMode="decimal"
            name="price"
            onChange={({ currentTarget }) => setPrice(currentTarget.value)}
            placeholder="300 ou 300,00"
            required
            value={price}
          />
          <p aria-live="polite" className="mt-1 text-xs text-muted-foreground" id="price-help">
            {priceError
              ? <span className="text-danger-foreground">{priceError}</span>
              : pricePreview
                ? <>Montant à confirmer : <strong>{pricePreview}</strong></>
                : "Utilisez une virgule ou un point pour les décimales, par exemple 300,00."}
          </p>
        </div>
      </div>
      <div className="grid gap-5 sm:grid-cols-2">
        <div>
          <label className="block text-sm font-medium text-foreground" htmlFor="currency">Devise</label>
          <input
            aria-describedby="currency-help"
            className={FIXED_INPUT_CLASS}
            disabled
            id="currency"
            value={PLAN_FORM_CURRENCY}
          />
          <p className="mt-1 text-xs text-muted-foreground" id="currency-help">Tous les prix sont en dirhams marocains (MAD).</p>
        </div>
        <div>
          <label className="block text-sm font-medium text-foreground" htmlFor="isActive">Statut</label>
          <NativeSelect
            className={INPUT_CLASS}
            id="isActive"
            name="isActive"
            onChange={({ currentTarget }) => setIsActive(currentTarget.value)}
            value={isActive}
          >
            <option value="true">Active</option>
            <option value="false">Inactive</option>
          </NativeSelect>
        </div>
      </div>
      {state.message ? <p aria-live="polite" className="rounded-lg border border-danger-border bg-danger/50 px-4 py-3 text-sm text-danger-foreground" role="alert">{state.message}</p> : null}
      <SubmitButton disabled={!parsedPrice.ok || isPending} editing={Boolean(plan)} />
    </form>
  );
}
