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
import type { AdminActionState } from "../../../action-state";

export const inputClass =
  "mt-1 w-full rounded-lg border border-border bg-background px-3 py-2 text-foreground placeholder:text-muted-foreground focus:border-primary focus:outline-none";
export const labelClass = "block text-sm font-medium text-foreground";
export const buttonClass =
  "rounded-lg bg-primary px-4 py-2 font-semibold text-primary-foreground transition hover:bg-primary/90 disabled:cursor-wait disabled:opacity-60";
export const ghostButtonClass =
  "rounded-lg border border-border px-4 py-2 font-semibold text-foreground transition hover:border-border disabled:cursor-wait disabled:opacity-60";

export const dangerButtonClass =
  "rounded-lg border border-danger-border px-4 py-2 font-semibold text-danger-foreground transition hover:bg-danger disabled:cursor-wait disabled:opacity-60";

export function ActionError({ message }: { message: string | null }) {
  if (!message) return null;
  return (
    <p
      role="alert"
      className="rounded-lg border border-danger-border bg-danger/60 px-3 py-2 text-sm text-danger-foreground"
    >
      {message}
    </p>
  );
}

export function submitKeepingEntries(action: (formData: FormData) => void) {
  return (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const formData = new FormData(event.currentTarget);
    startTransition(() => action(formData));
  };
}

export function TimezoneField({
  state,
  children,
  ...input
}: {
  state: AdminActionState;
  children: ReactNode;
  defaultValue?: string;
  placeholder?: string;
  required?: boolean;
}) {
  const id = useId();
  const errorId = `${id}-error`;
  const inputRef = useRef<HTMLInputElement | null>(null);
  const error = state.timezoneError;

  useEffect(() => {
    if (state.timezoneError) inputRef.current?.focus();
  }, [state]);

  return (
    <div>
      <label className={labelClass} htmlFor={id}>
        {children}
      </label>
      {error ? (
        <p role="alert" className="mt-1 text-xs font-medium text-danger-foreground" id={errorId}>
          {error}
        </p>
      ) : null}
      <input
        {...input}
        aria-describedby={error ? errorId : undefined}
        aria-invalid={error ? true : undefined}
        className={`${inputClass} focus-visible:ring-2 focus-visible:ring-ring aria-invalid:border-danger-foreground`}
        id={id}
        maxLength={50}
        name="timezone"
        ref={inputRef}
      />
    </div>
  );
}

export function useDestructiveConfirmation() {
  const [confirming, setConfirming] = useState(false);
  const confirmRef = useRef<HTMLButtonElement | null>(null);
  const triggerRef = useRef<HTMLButtonElement | null>(null);
  const restoreFocusRef = useRef(false);

  useEffect(() => {
    if (confirming) {
      confirmRef.current?.focus();
      return;
    }
    if (!restoreFocusRef.current) return;
    restoreFocusRef.current = false;
    triggerRef.current?.focus();
  }, [confirming]);

  return {
    confirming,
    confirmRef,
    triggerRef,
    request: () => setConfirming(true),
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
  triggerRef,
  onCancel,
}: {
  title: string;
  consequence: string;
  confirmLabel: string;
  confirmButtonClass: string;
  pending: boolean;
  confirmRef: RefObject<HTMLButtonElement | null>;
  triggerRef: RefObject<HTMLButtonElement | null>;
  onCancel: () => void;
}) {
  const consequenceId = useId();
  return (
    <div
      role="group"
      aria-label={title}
      className="space-y-2 rounded-lg border border-danger-border bg-danger/40 p-3"
    >
      <p className="text-sm font-semibold text-danger-foreground">{title}</p>
      <p className="text-sm text-foreground" id={consequenceId}>
        {consequence}
      </p>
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
          ref={triggerRef}
          type="button"
        >
          Cancel
        </Button>
      </div>
    </div>
  );
}
