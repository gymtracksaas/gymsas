import type { ChangeEvent } from "react";

import { FieldLabel } from "@/components/ui/field";

/**
 * One labelled text input.
 *
 * Every field on every screen goes through here, so "each input has an
 * associated label" is a property of the component rather than a per-screen
 * habit: the `htmlFor`/`id` pair cannot drift apart, and the hint is wired to the
 * input through `aria-describedby` so it is announced with the label instead of
 * being decorative text floating under the box.
 *
 * Server-safe (no hooks), so it can be used by both a server page and a client
 * form.
 */

export interface TextFieldProps {
  id: string;
  name: string;
  label: string;
  type: "email" | "password" | "search";
  autoComplete: string;
  placeholder: string;
  value: string;
  onChange: (value: string) => void;
  hint?: string;
  inputMode?: "email";
  minLength?: number;
  maxLength?: number;
  required?: boolean;
  disabled?: boolean;
  /** Id of an inline error/status element to associate with this field. */
  describedBy?: string;
}

export function TextField({
  id,
  name,
  label,
  type,
  autoComplete,
  placeholder,
  value,
  onChange,
  hint,
  inputMode,
  minLength,
  maxLength,
  required = false,
  disabled = false,
  describedBy,
}: TextFieldProps) {
  const hintId = hint ? `${id}-hint` : undefined;
  const describedByValue = [hintId, describedBy].filter(Boolean).join(" ") || undefined;

  return (
    <div>
      <FieldLabel htmlFor={id}>
        {label}
      </FieldLabel>
      <input
        aria-describedby={describedByValue}
        autoComplete={autoComplete}
        className="mt-1.5 w-full rounded-lg border border-border bg-background px-3 py-2.5 text-base text-foreground placeholder:text-muted-foreground focus:border-primary focus:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background disabled:cursor-not-allowed disabled:opacity-60 sm:text-sm"
        disabled={disabled}
        id={id}
        inputMode={inputMode}
        maxLength={maxLength}
        minLength={minLength}
        name={name}
        placeholder={placeholder}
        required={required}
        type={type}
        value={value}
        onChange={(event: ChangeEvent<HTMLInputElement>) => onChange(event.target.value)}
      />
      {hint ? (
        <p className="mt-1.5 text-xs leading-relaxed text-muted-foreground" id={hintId}>
          {hint}
        </p>
      ) : null}
    </div>
  );
}