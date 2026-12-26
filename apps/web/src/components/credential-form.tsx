import type { FormEventHandler, ReactNode } from "react";

import { FORM_SUBMIT_CLASS } from "@/components/actions";
import { StatusMessage } from "@/components/status";
import { TextField } from "@/components/text-field";
import { Button } from "@/components/ui/button";
import { fieldsFor, type AuthScreen } from "@/lib/ui/auth";

interface CredentialFormProps {
  screen: AuthScreen;
  error: string | null;
  values: Record<string, string>;
  onFieldChange: (name: string, value: string) => void;
  onSubmit: FormEventHandler<HTMLFormElement>;
  pending: boolean;
  disabled: boolean;
  label: string;
  submitIcon?: ReactNode;
  children?: ReactNode;
}

export function CredentialForm({
  screen,
  error,
  values,
  onFieldChange,
  onSubmit,
  pending,
  disabled,
  label,
  submitIcon,
  children,
}: CredentialFormProps) {
  const errorId = `${screen}-error`;
  const errorLabel = screen === "login" ? "Échec de la connexion" : "Compte non créé";

  return (
    <form className="space-y-5" onSubmit={onSubmit}>
      {error ? (
        <StatusMessage id={errorId} label={errorLabel} tone="critical">
          {error}
        </StatusMessage>
      ) : null}
      {fieldsFor(screen).map((field) => (
        <TextField
          key={field.id}
          autoComplete={field.autoComplete}
          describedBy={error ? errorId : undefined}
          disabled={disabled}
          hint={field.hint}
          id={field.id}
          inputMode={field.inputMode}
          label={field.label}
          minLength={field.minLength}
          name={field.name}
          onChange={(value) => onFieldChange(field.name, value)}
          placeholder={field.placeholder}
          required={field.required}
          type={field.type}
          value={values[field.name] ?? ""}
        />
      ))}
      <Button
        variant="unstyled"
        aria-busy={pending}
        className={FORM_SUBMIT_CLASS}
        disabled={disabled}
        type="submit"
      >
        {label}
        {submitIcon}
      </Button>
      <p aria-live="polite" className="sr-only" role="status">
        {pending ? label : ""}
      </p>
      {children}
    </form>
  );
}
