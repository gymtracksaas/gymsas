"use client";
import { onboardingLinkClass } from "@/components/ui/link-styles";
import { Button } from "@/components/ui/button";
import { TimeZoneCombobox } from "@/components/time-zone-combobox";
import { useId, useRef, useState } from "react";
import type { FirstSiteActionResult } from "@/lib/api/first-site";
import { createFirstSiteAction } from "./actions";
import { TelemetryScreen } from "@/app/_components/telemetry-screen";
import { analyticsEpoch, captureProductEvent } from "@/lib/telemetry/analytics";

const INPUT_CLASS =
  "h-11 w-full rounded-xl border border-border bg-background/60 px-3.5 py-2.5 text-base text-foreground transition-colors placeholder:text-muted-foreground focus:border-primary focus:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background aria-invalid:border-danger-foreground read-only:opacity-70 sm:text-sm";

function resultTone(result: FirstSiteActionResult): string {
  if (result === "completed") return "text-primary";
  if (result === "invalid" || result === "denied") return "text-danger-foreground";
  if (result === "blocked" || result === "uncertain") return "text-warning-foreground";
  return "text-muted-foreground";
}

export function FirstSiteForm({ timezone, sessionRevision }: { timezone: string; sessionRevision: string | null }) {
  const nameId = useId();
  const nameErrorId = `${nameId}-error`;
  const nameRef = useRef<HTMLInputElement | null>(null);
  const zoneRef = useRef<HTMLInputElement | null>(null);

  const [name, setName] = useState("");
  const [zone, setZone] = useState(timezone);
  const [pending, setPending] = useState(false);
  const [result, setResult] = useState<FirstSiteActionResult | null>(null);
  const [nameError, setNameError] = useState<string | null>(null);
  const [zoneError, setZoneError] = useState<string | null>(null);
  const [errorKey, setErrorKey] = useState(0);

  async function submit(formData: FormData) {
    if (pending) return;
    const trimmedName = name.trim();
    if (!trimmedName || trimmedName.length > 150) {
      setNameError("Enter a site name.");
      setZoneError(null);
      setResult(null);
      setErrorKey((count) => count + 1);
      nameRef.current?.focus();
      return;
    }

    setNameError(null);
    setZoneError(null);
    const epoch = analyticsEpoch();
    captureProductEvent({ event: "first_site_submit_attempted" }, epoch);
    setPending(true);
    try {
      const outcome = await createFirstSiteAction(formData);
      if (outcome === "invalid") {
        setZoneError("Choose a valid time zone. Your site name has been kept.");
        setResult(null);
        setErrorKey((count) => count + 1);
        captureProductEvent({ event: "first_site_submit_failed", reason: outcome }, epoch);
        zoneRef.current?.focus();
        return;
      }
      setResult(outcome);
      if (outcome === "completed") {
        captureProductEvent({ event: "first_site_completion_observed" }, epoch);
        window.location.replace("/dashboard");
      } else {
        captureProductEvent({ event: "first_site_submit_failed", reason: outcome }, epoch);
      }
    } catch {
      captureProductEvent({ event: "first_site_submit_failed", reason: "uncertain" }, epoch);
      setResult("uncertain");
    } finally {
      setPending(false);
    }
  }

  return (
    <><TelemetryScreen context="first-site" sessionRevision={sessionRevision} /><form
      aria-busy={pending}
      action={submit}
      noValidate
      className="space-y-6 rounded-2xl border border-border bg-card p-5 sm:p-6"
    >
      <p className="text-sm leading-relaxed text-muted-foreground">
        Password changed. Next: create your first site. Gymtrack will activate
        your organization when all checks pass.
      </p>
      <div className="space-y-4">
        <div className="space-y-1.5">
          <label className="block text-sm font-medium text-foreground" htmlFor={nameId}>Site name</label>
          <input
            aria-describedby={nameError ? nameErrorId : undefined}
            aria-invalid={nameError ? true : undefined}
            autoComplete="organization"
            className={INPUT_CLASS}
            id={nameId}
            name="name"
            ref={nameRef}
            required
            maxLength={150}
            value={name}
            onChange={(event) => {
              setName(event.target.value);
              if (nameError) setNameError(null);
            }}
            readOnly={pending}
          />
          {nameError ? (
            <p key={errorKey} className="text-xs font-medium text-danger-foreground" id={nameErrorId} role="alert">
              {nameError}
            </p>
          ) : null}
        </div>
        <TimeZoneCombobox
          value={zone}
          onValueChange={(next) => {
            setZone(next);
            if (zoneError) setZoneError(null);
          }}
          readOnly={pending}
          hint={`Defaults to ${timezone}. Used for cash totals, due dates and membership expiry at this site.`}
          error={zoneError}
          errorKey={errorKey}
          inputRef={zoneRef}
        />
      </div>
      {result ? (
        <p
          role="status"
          aria-live="polite"
          className={`text-sm leading-relaxed ${resultTone(result)}`}
        >
          {result === "denied"
            ? "Access changed. Sign in again or contact your administrator."
            : result === "blocked"
              ? "Setup needs administrator review. No additional site was created."
              : result === "completed"
                ? "Site created. Opening your workspace…"
                : "The result could not be confirmed. Check setup status before retrying; retry with the same details to recover safely."}
        </p>
      ) : null}
      <div className="flex flex-wrap items-center gap-x-5 gap-y-3 border-t border-border pt-5">
        <Button variant="unstyled"
          className="inline-flex min-h-11 items-center justify-center rounded-xl bg-primary px-5 py-2.5 font-semibold text-primary-foreground transition-colors hover:bg-primary/90 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background disabled:cursor-wait disabled:opacity-60"
          disabled={pending || result === "completed"}
          type="submit"
        >
          {pending ? "Creating site…" : "Create first site"}
        </Button>
        <a className={onboardingLinkClass} href="/onboarding/first-site">
          Check setup status
        </a>
      </div>
    </form></>
  );
}
