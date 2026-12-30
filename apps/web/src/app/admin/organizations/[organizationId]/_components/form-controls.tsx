import {
  startTransition,
  useEffect,
  useId,
  useRef,
  useState,
  type FormEvent,
  type ReactNode,
  type RefObject,
} from "react";

import { Button } from "@/components/ui/button";
import { TimeZoneCombobox } from "@/components/time-zone-combobox";
import type { AdminActionState } from "../../../action-state";

export const inputClass =
  "mt-1 w-full rounded-lg border border-border bg-background px-3 py-2 text-foreground placeholder:text-muted-foreground focus:border-primary focus:outline-none";
export const labelClass = "block text-sm font-medium text-foreground";
export const buttonClass =
  "rounded-full bg-primary px-4 py-2 font-semibold text-primary-foreground transition hover:bg-primary/90 disabled:cursor-wait disabled:opacity-60";
export const ghostButtonClass =
  "rounded-full border border-border px-4 py-2 font-semibold text-foreground transition hover:border-border disabled:cursor-wait disabled:opacity-60";

export const dangerButtonClass =
  "rounded-full border border-danger-border px-4 py-2 font-semibold text-danger-foreground transition hover:bg-danger disabled:cursor-wait disabled:opacity-60";

export function ActionError({ message, attempt }: { message: string | null; attempt?: number }) {
  if (!message) return null;
  return (
    <p
      key={attempt}
      role="alert"
      className="rounded-lg border border-danger-border bg-danger/60 px-3 py-2 text-sm text-danger-foreground"
    >
      {message}
    </p>
  );
}

export function submitKeepingEntries(
  action: (formData: FormData) => void,
  onSubmit?: () => void,
) {
  return (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    onSubmit?.();
    const formData = new FormData(event.currentTarget);
    startTransition(() => action(formData));
  };
}

export function AdminTimeZoneField({
  state,
  defaultValue,
  disabled,
  error,
  errorKey,
  required,
}: {
  state: AdminActionState;
  defaultValue: string;
  disabled?: boolean;
  error?: string | null;
  errorKey?: number;
  required?: boolean;
}) {
  const inputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    if (state.timezoneError) inputRef.current?.focus();
  }, [state]);

  return (
    <TimeZoneCombobox
      locale="en"
      defaultValue={defaultValue}
      disabled={disabled}
      error={error}
      errorKey={errorKey}
      inputRef={inputRef}
      required={required}
    />
  );
}

export function useDestructiveConfirmation() {
  const [confirming, setConfirming] = useState(false);
  const confirmRef = useRef<HTMLButtonElement | null>(null);
  const reasonRef = useRef<HTMLTextAreaElement | null>(null);
  const triggerRef = useRef<HTMLButtonElement | null>(null);
  const restoreFocusRef = useRef(false);

  useEffect(() => {
    if (confirming) {
      confirmRef.current?.focus();
      reasonRef.current?.focus();
      return;
    }
    if (!restoreFocusRef.current) return;
    restoreFocusRef.current = false;
    triggerRef.current?.focus();
  }, [confirming]);

  return {
    confirming,
    confirmRef,
    reasonRef,
    triggerRef,
    request: () => setConfirming(true),
    reset: () => setConfirming(false),
    cancel: () => {
      restoreFocusRef.current = true;
      setConfirming(false);
    },
  };
}

export function ConfirmationPrompt({
  title,
  consequence,
  confirmLabel,
  confirmButtonClass,
  pending,
  confirmRef,
  onCancel,
  children,
}: {
  title: string;
  consequence: string;
  confirmLabel: string;
  confirmButtonClass: string;
  pending: boolean;
  confirmRef: RefObject<HTMLButtonElement | null>;
  onCancel: () => void;
  children?: ReactNode;
}) {
  const consequenceId = useId();
  return (
    <div
      role="group"
      aria-label={title}
      className="space-y-2 rounded-lg border border-danger-border bg-danger/40 p-3"
      onKeyDown={(event) => {
        if (event.key === "Escape" && !pending) {
          event.preventDefault();
          onCancel();
        }
      }}
    >
      <p className="text-sm font-semibold text-danger-foreground">{title}</p>
      <p className="text-sm text-foreground" id={consequenceId}>
        {consequence}
      </p>
      {children}
      <div className="flex flex-wrap items-center gap-2">
        <Button variant="unstyled"
          aria-describedby={consequenceId}
          className={confirmButtonClass}
          disabled={pending}
          ref={confirmRef}
          type="submit"
        >
          {pending ? "Working…" : confirmLabel}
        </Button>
        <Button variant="unstyled"
          className={ghostButtonClass}
          disabled={pending}
          onClick={onCancel}
          type="button"
        >
          Cancel
        </Button>
      </div>
    </div>
  );
}
