"use client";

import { Button } from "@/components/ui/button";
import { TimeZoneCombobox } from "@/components/time-zone-combobox";
import { useActionState, useEffect, useRef, useState } from "react";

import { createOrganizationAction } from "../_actions/create-organization.ts";
import {
  organizationField,
  slugifyOrganizationName,
  type CreateOrganizationFieldDescriptor,
  type CreateOrganizationFieldError,
  type CreateOrganizationFieldName,
} from "./create-organization-fields.ts";
import {
  describeCreateOrganizationPanelTone,
  describeCreateOrganizationSubmit,
  initialCreateOrganizationState,
} from "./create-organization-form-state.ts";

const controlClass =
  "mt-1 h-11 w-full rounded-lg border border-border bg-background px-3 py-2 text-foreground placeholder:text-muted-foreground focus:border-primary focus:outline-none";

const buttonClass =
  "min-h-11 rounded-full bg-primary px-4 py-2 font-semibold text-primary-foreground transition hover:bg-primary/90 disabled:cursor-wait disabled:opacity-60";

function fieldId(name: CreateOrganizationFieldName): string {
  return `create-organization-${name}`;
}

function hintId(name: CreateOrganizationFieldName): string {
  return `create-organization-${name}-hint`;
}

function errorId(name: CreateOrganizationFieldName): string {
  return `create-organization-${name}-error`;
}

export function CreateOrganizationForm() {
  const [state, action, pending] = useActionState(
    createOrganizationAction,
    initialCreateOrganizationState,
  );
  const [timezone, setTimezone] = useState(state.values.timezone);
  const [errorKey, setErrorKey] = useState(0);
  const fieldRefs = useRef<
    Partial<Record<CreateOrganizationFieldName, HTMLInputElement | null>>
  >({});


  // Send focus to the first field Gymtrack would not accept, so a keyboard Admin
  // is not left at the top of a long form after a rejected submit.
  useEffect(() => {
    const first = state.fieldErrors[0];
    if (!first) return;
    fieldRefs.current[first.name]?.focus();
  }, [state.fieldErrors]);

  const submit = describeCreateOrganizationSubmit(pending);
  const tone = describeCreateOrganizationPanelTone(state.outcome);
  const timezoneError = findFieldError(state.fieldErrors, "timezone");

  return (
    <form action={action} onSubmit={() => setErrorKey((count) => count + 1)} className="space-y-6">
      {state.message ? (
        <p
          key={errorKey}
          className={
            tone === "alert"
              ? "rounded-lg border border-danger-border bg-danger/60 px-4 py-3 text-sm text-danger-foreground"
              : "rounded-lg border border-warning-border bg-warning/60 px-4 py-3 text-sm text-warning-foreground"
          }
          role="alert"
        >
          {state.message}
        </p>
      ) : null}

      <OrganizationField
        descriptor={organizationField("name")}
        error={findFieldError(state.fieldErrors, "name")}
        errorKey={errorKey}
        inputRef={(element) => {
          fieldRefs.current.name = element;
        }}
        value={state.values.name}
      />

      <div>
        <OrganizationField
          descriptor={organizationField("slug")}
          error={findFieldError(state.fieldErrors, "slug")}
          errorKey={errorKey}
          inputRef={(element) => {
            fieldRefs.current.slug = element;
          }}
          value={state.values.slug}
        />
        <Button variant="unstyled"
          className="mt-2 text-xs font-semibold text-primary underline underline-offset-4 hover:text-success-foreground disabled:cursor-not-allowed disabled:opacity-50"
          disabled={pending}
          onClick={() => {
            const nameInput = fieldRefs.current.name;
            const slugInput = fieldRefs.current.slug;
            if (!nameInput || !slugInput) return;
            const suggested = slugifyOrganizationName(nameInput.value);
            if (suggested.length === 0) return;
            slugInput.value = suggested;
            slugInput.focus();
          }}
          type="button"
        >
          Suggest a slug from the name
        </Button>
      </div>

      <div className="grid gap-5 sm:grid-cols-2">
        <OrganizationField
          descriptor={organizationField("phone")}
          error={findFieldError(state.fieldErrors, "phone")}
          errorKey={errorKey}
          inputRef={(element) => {
            fieldRefs.current.phone = element;
          }}
          value={state.values.phone}
        />
        <OrganizationField
          descriptor={organizationField("email")}
          error={findFieldError(state.fieldErrors, "email")}
          errorKey={errorKey}
          inputRef={(element) => {
            fieldRefs.current.email = element;
          }}
          value={state.values.email}
        />
      </div>

      <TimeZoneCombobox
        locale="en"
        id={fieldId("timezone")}
        value={timezone}
        onValueChange={setTimezone}
        label="Time zone"
        hint="Used for cash totals, due dates and membership expiry at this site. Sites created for this organization inherit it."
        error={timezoneError?.message}
        errorKey={errorKey}
        disabled={pending}
        inputRef={(element) => {
          fieldRefs.current.timezone = element;
        }}
        required
      />

      <p className="rounded-lg border border-border bg-background/60 px-4 py-3 text-sm text-foreground/80">
        Currency is set by Gymtrack and cannot be chosen here. The organization
        starts in <strong className="font-semibold text-foreground">provisioning</strong>{" "}
        and Gymtrack activates it once it has at least one site and exactly one
        active Owner.
      </p>

      <Button variant="unstyled" className={buttonClass} disabled={submit.disabled} type="submit">
        {submit.label}
      </Button>
    </form>
  );
}

function findFieldError(
  errors: readonly CreateOrganizationFieldError[],
  name: CreateOrganizationFieldName,
): CreateOrganizationFieldError | undefined {
  return errors.find((error) => error.name === name);
}

function OrganizationField({
  descriptor,
  error,
  errorKey,
  inputRef,
  value,
}: {
  descriptor: CreateOrganizationFieldDescriptor;
  error: CreateOrganizationFieldError | undefined;
  errorKey: number;
  inputRef: (element: HTMLInputElement | null) => void;
  value: string;
}) {
  const describedBy = [hintId(descriptor.name), error ? errorId(descriptor.name) : null]
    .filter((id): id is string => id !== null)
    .join(" ");

  return (
    <div>
      <label className="block text-sm font-medium text-foreground" htmlFor={fieldId(descriptor.name)}>
        {descriptor.label}
        {descriptor.required ? (
          <span aria-hidden="true" className="ml-1 text-muted-foreground">
            *
          </span>
        ) : null}
      </label>
      <input
        aria-describedby={describedBy}
        aria-invalid={error ? true : undefined}
        aria-required={descriptor.required || undefined}
        autoComplete={descriptor.autoComplete}
        className={error ? `${controlClass} border-danger-foreground` : controlClass}
        defaultValue={value}
        id={fieldId(descriptor.name)}
        maxLength={descriptor.maxLength}
        name={descriptor.name}
        pattern={descriptor.pattern}
        ref={inputRef}
        required={descriptor.required}
        type={descriptor.inputType}
      />
      <p className="mt-1 text-xs text-muted-foreground" id={hintId(descriptor.name)}>
        {descriptor.hint}
      </p>
      {error ? (
        <p key={errorKey} className="mt-1 text-xs font-medium text-danger-foreground" id={errorId(descriptor.name)} role="alert">
          {error.message}
        </p>
      ) : null}
    </div>
  );
}
