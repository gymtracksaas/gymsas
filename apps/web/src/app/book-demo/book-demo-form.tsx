"use client";

import { Button } from "@/components/ui/button";
import { useEffect, useRef, useState, type FormEvent } from "react";

import {
  FORM_SUBMIT_CLASS,
  SECONDARY_ACTION_CLASS,
} from "@/components/actions";
import { StatusPill } from "@/components/status";
import {
  createIdempotencyKey,
  payloadFingerprint,
} from "@/lib/demo-requests/idempotency.ts";
import { createSubmissionDeadline } from "@/lib/demo-requests/deadline.ts";
import {
  normalizeDemoValues,
  validateDemoValues,
  type DemoRequestField,
  type DemoRequestValues,
} from "@/lib/demo-requests/validation.ts";
import {
  DEMO_REQUEST_FIELD_SPECS,
  DEMO_REQUEST_PAGE_COPY,
  DEMO_REQUEST_SUCCESS_COPY,
  conflictMessage,
  fieldErrorMessage,
  payloadTooLargeMessage,
  rateLimitMessage,
  serviceFailureMessage,
  submitButtonLabel,
  unknownFieldMessage,
} from "@/lib/ui/demo-request.ts";

type FieldCode = "REQUIRED" | "INVALID" | "TOO_LONG";

type FormState =
  | { kind: "idle" }
  | { kind: "submitting" }
  | { kind: "success" }
  | {
      kind: "invalid";
      errors: Partial<Record<DemoRequestField, string>>;
      formError?: string;
    }
  | { kind: "problem"; message: string };

const EMPTY: DemoRequestValues = {
  fullName: "",
  email: "",
  phone: "",
  gymName: "",
};

const FIELD_CODES: readonly FieldCode[] = ["REQUIRED", "INVALID", "TOO_LONG"];

/** Route-local control styling: the same dark field the other forms use. */
const INPUT_CLASS =
  "mt-2 h-11 w-full rounded-lg border border-border bg-background px-3 text-base text-foreground placeholder:text-muted-foreground focus:border-primary focus:outline-none focus-visible:ring-3 focus-visible:ring-ring/50 disabled:cursor-wait disabled:opacity-60 sm:text-sm";

const INPUT_ERROR_CLASS =
  "border-danger-foreground focus:border-danger-foreground focus-visible:ring-danger-foreground/40";

function asRecord(value: unknown): Record<string, unknown> | null {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

async function readBody(response: Response): Promise<Record<string, unknown> | null> {
  try {
    return asRecord(await response.json());
  } catch {
    return null;
  }
}

function errorMessages(value: unknown): Partial<Record<DemoRequestField, string>> {
  const source = asRecord(value);
  if (!source) return {};
  const result: Partial<Record<DemoRequestField, string>> = {};
  for (const spec of DEMO_REQUEST_FIELD_SPECS) {
    const code = source[spec.name];
    if (typeof code === "string" && (FIELD_CODES as readonly string[]).includes(code)) {
      result[spec.name] = fieldErrorMessage(spec.name, code as FieldCode);
    }
  }
  return result;
}

/**
 * Accessible public request form.
 *
 * The browser sends only the four approved values and a technical retry key to
 * the same-origin relay. Native validation is disabled so every message is the
 * same fixed, translated copy; focus moves to the first invalid field or to the
 * success heading. No value is ever placed in a URL or console.
 */
export default function BookDemoForm() {
  const [values, setValues] = useState<DemoRequestValues>(EMPTY);
  const [state, setState] = useState<FormState>({ kind: "idle" });
  const attempt = useRef<{ key: string; fingerprint: string } | null>(null);
  const attemptSequence = useRef(0);
  const successHeading = useRef<HTMLHeadingElement>(null);

  const pending = state.kind === "submitting";

  // Move focus to the receipt once it replaces the form, so keyboard and
  // screen-reader users are not left on a removed control.
  useEffect(() => {
    if (state.kind === "success") successHeading.current?.focus();
  }, [state.kind]);

  function update(field: DemoRequestField, value: string) {
    setValues((current) => ({ ...current, [field]: value }));
    if (state.kind === "invalid" && state.errors[field]) {
      setState((current) => {
        if (current.kind !== "invalid") return current;
        const errors = { ...current.errors };
        delete errors[field];
        return { ...current, errors };
      });
    }
  }

  function keyFor(normalized: DemoRequestValues): string {
    const fingerprint = payloadFingerprint(normalized);
    if (!attempt.current || attempt.current.fingerprint !== fingerprint) {
      attempt.current = { key: createIdempotencyKey(), fingerprint };
    }
    return attempt.current.key;
  }

  function focusFirstError(errors: Partial<Record<DemoRequestField, string>>) {
    const first = DEMO_REQUEST_FIELD_SPECS.find((spec) => errors[spec.name]);
    if (first) document.getElementById(first.id)?.focus();
  }

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (pending) return;

    const client = validateDemoValues(values);
    if (!client.ok) {
      setState({ kind: "invalid", errors: client.errors });
      focusFirstError(client.errors);
      return;
    }

    const normalized = normalizeDemoValues(values);
    const sequence = attemptSequence.current + 1;
    attemptSequence.current = sequence;
    setState({ kind: "submitting" });

    const deadline = createSubmissionDeadline();
    let response: Response;
    let body: Record<string, unknown> | null;
    try {
      response = await fetch("/book-demo/submit", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "Idempotency-Key": keyFor(normalized),
        },
        body: JSON.stringify(normalized),
        cache: "no-store",
        signal: deadline.signal,
      });
      // The same signal aborts a stalled response body read.
      body = await readBody(response);
    } catch {
      // A network failure, an aborted body read or the deadline expiring all
      // collapse to the neutral "could not confirm" outcome; the idempotency
      // key is preserved so a retry is not a duplicate.
      if (attemptSequence.current === sequence) {
        setState({ kind: "problem", message: serviceFailureMessage() });
      }
      return;
    } finally {
      deadline.dispose();
    }

    // A superseded attempt (for example after "send another request" or a
    // restart) must never overwrite the current screen.
    if (attemptSequence.current !== sequence) return;

    if (response.ok && body?.status === "pending" && body.code === undefined) {
      attempt.current = null;
      setState({ kind: "success" });
      return;
    }
    if (response.ok) {
      // A 2xx that does not carry the documented pending receipt is not proof
      // that the request was stored; keep the retry key and report unavailable.
      setState({ kind: "problem", message: serviceFailureMessage() });
      return;
    }

    const code = typeof body?.code === "string" ? body.code : undefined;
    if (response.status === 400) {
      if (code === "UNKNOWN_FIELD") {
        setState({ kind: "problem", message: unknownFieldMessage() });
        return;
      }
      const errors = errorMessages(body?.fields);
      setState({
        kind: "invalid",
        errors,
        ...(Object.keys(errors).length === 0
          ? { formError: "Vérifiez les champs puis réessayez." }
          : {}),
      });
      focusFirstError(errors);
      return;
    }
    if (response.status === 413) {
      setState({ kind: "problem", message: payloadTooLargeMessage() });
      return;
    }
    if (response.status === 409) {
      attempt.current = null;
      setState({ kind: "problem", message: conflictMessage() });
      return;
    }
    if (response.status === 429) {
      const seconds =
        typeof body?.retryAfterSeconds === "number" ? body.retryAfterSeconds : 60;
      setState({ kind: "problem", message: rateLimitMessage(seconds) });
      return;
    }
    setState({ kind: "problem", message: serviceFailureMessage() });
  }

  function restart() {
    attemptSequence.current += 1;
    attempt.current = null;
    setValues(EMPTY);
    setState({ kind: "idle" });
  }

  if (state.kind === "success") {
    return (
      <section
        aria-labelledby="demo-success-title"
        className="rounded-2xl border border-success-border bg-success/30 p-5 sm:p-6"
        role="status"
      >
        <StatusPill tone="positive" label={DEMO_REQUEST_SUCCESS_COPY.status} />
        <h2
          className="mt-4 text-xl font-semibold tracking-tight focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background focus-visible:outline-none sm:text-2xl"
          id="demo-success-title"
          ref={successHeading}
          tabIndex={-1}
        >
          {DEMO_REQUEST_SUCCESS_COPY.title}
        </h2>
        <p className="mt-3 leading-relaxed text-muted-foreground">
          {DEMO_REQUEST_SUCCESS_COPY.description}
        </p>
        <div className="mt-6">
          <Button variant="unstyled" className={SECONDARY_ACTION_CLASS} onClick={restart} type="button">
            Envoyer une autre demande
          </Button>
        </div>
      </section>
    );
  }

  const errors = state.kind === "invalid" ? state.errors : {};
  const formError = state.kind === "invalid" ? state.formError : undefined;
  const problem = state.kind === "problem" ? state.message : undefined;

  return (
    <form
      aria-busy={pending}
      className="grid gap-5"
      noValidate
      onSubmit={handleSubmit}
    >
      <p className="text-sm text-muted-foreground">{DEMO_REQUEST_PAGE_COPY.requiredNote}</p>

      {formError ? (
        <p
          className="rounded-lg border border-danger-border bg-danger/50 px-4 py-3 text-sm leading-relaxed text-danger-foreground"
          role="alert"
        >
          {formError}
        </p>
      ) : null}
      {problem ? (
        <p
          className="rounded-lg border border-danger-border bg-danger/50 px-4 py-3 text-sm leading-relaxed text-danger-foreground"
          role="alert"
        >
          {problem}
        </p>
      ) : null}

      {DEMO_REQUEST_FIELD_SPECS.map((spec) => {
        const error = errors[spec.name];
        const hintId = spec.hint ? `${spec.id}-hint` : undefined;
        const errorId = error ? `${spec.id}-error` : undefined;
        const describedBy = [hintId, errorId].filter(Boolean).join(" ") || undefined;
        return (
          <div key={spec.id}>
            <label
              className="block text-sm font-medium text-foreground"
              htmlFor={spec.id}
            >
              {spec.label}
            </label>
            <input
              aria-describedby={describedBy}
              aria-invalid={error ? true : undefined}
              autoComplete={spec.autoComplete}
              className={error ? `${INPUT_CLASS} ${INPUT_ERROR_CLASS}` : INPUT_CLASS}
              disabled={pending}
              id={spec.id}
              inputMode={spec.inputMode}
              name={spec.name}
              onChange={(event) => update(spec.name, event.target.value)}
              placeholder={spec.placeholder}
              required
              type={spec.type}
              value={values[spec.name]}
            />
            {spec.hint ? (
              <p
                className="mt-1.5 text-xs leading-relaxed text-muted-foreground"
                id={hintId}
              >
                {spec.hint}
              </p>
            ) : null}
            {error ? (
              <p
                className="mt-1.5 text-sm font-medium text-danger-foreground"
                id={errorId}
                role="alert"
              >
                {error}
              </p>
            ) : null}
          </div>
        );
      })}

      <Button variant="unstyled"
        aria-busy={pending}
        className={FORM_SUBMIT_CLASS}
        disabled={pending}
        type="submit"
      >
        {submitButtonLabel(pending)}
      </Button>
      <p aria-live="polite" className="sr-only" role="status">
        {pending ? submitButtonLabel(true) : ""}
      </p>
      <p className="text-center text-xs leading-relaxed text-muted-foreground">
        Ces informations servent uniquement à examiner votre demande. Elles ne
        créent ni compte ni accès à Gymtrack.
      </p>
    </form>
  );
}
