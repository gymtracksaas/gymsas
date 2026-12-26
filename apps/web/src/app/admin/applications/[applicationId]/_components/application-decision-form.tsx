"use client";

import { Button } from "@/components/ui/button";
import { useActionState, useEffect, useRef, useState } from "react";

type DecisionState = {
  readonly error: string | null;
  readonly conflict: string | boolean | null;
};

type DecisionFormProps<State extends DecisionState> = {
  applicationId: string;
  decisionVersion: number;
  action: (state: State, formData: FormData) => Promise<State>;
  initialState: Awaited<State>;
  triggerLabel: string;
  confirmLabel: string;
  pendingLabel: string;
  consequenceId: string;
  consequence: string;
  panelClassName: string;
  headingClassName: string;
  primaryClassName: string;
  secondaryClassName: string;
  conflictNotice?: string;
};

export function ApplicationDecisionForm<State extends DecisionState>({
  applicationId,
  decisionVersion,
  action,
  initialState,
  triggerLabel,
  confirmLabel,
  pendingLabel,
  consequenceId,
  consequence,
  panelClassName,
  headingClassName,
  primaryClassName,
  secondaryClassName,
  conflictNotice,
}: DecisionFormProps<State>) {
  const [state, formAction, pending] = useActionState<State, FormData>(
    action,
    initialState,
  );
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

  const [lastState, setLastState] = useState(state);
  if (state !== lastState) {
    setLastState(state);
    if (state.conflict) setConfirming(false);
  }

  return (
    <form action={formAction} className="space-y-3">
      <input name="id" type="hidden" value={applicationId} />
      <input name="decisionVersion" type="hidden" value={decisionVersion} />

      {state.error ? (
        <p
          role="alert"
          className="rounded-xl border border-danger-border bg-danger/40 px-4 py-3 text-sm leading-relaxed text-danger-foreground"
        >
          {state.error}
          {state.conflict ? conflictNotice : null}
        </p>
      ) : null}

      {confirming ? (
        <div
          role="group"
          aria-label={confirmLabel}
          className={panelClassName}
        >
          <p className={headingClassName}>{confirmLabel}</p>
          <p className="text-sm leading-relaxed text-foreground" id={consequenceId}>
            {consequence}
          </p>
          <div className="flex flex-wrap items-center gap-2">
            <Button
              variant="unstyled"
              aria-describedby={consequenceId}
              className={primaryClassName}
              disabled={pending}
              ref={confirmRef}
              type="submit"
            >
              {pending ? pendingLabel : confirmLabel}
            </Button>
            <Button
              variant="unstyled"
              className={secondaryClassName}
              disabled={pending}
              onClick={() => {
                restoreFocusRef.current = true;
                setConfirming(false);
              }}
              type="button"
            >
              Cancel
            </Button>
          </div>
        </div>
      ) : (
        <Button
          variant="unstyled"
          className={primaryClassName}
          disabled={pending}
          onClick={() => setConfirming(true)}
          ref={triggerRef}
          type="button"
        >
          {triggerLabel}
        </Button>
      )}
    </form>
  );
}
