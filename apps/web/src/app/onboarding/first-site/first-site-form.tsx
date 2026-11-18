"use client";
import { useState } from "react";
import { useRouter } from "next/navigation";
import type { FirstSiteActionResult } from "@/lib/api/first-site";
import { createFirstSiteAction } from "./actions";
import { TelemetryScreen } from "@/app/_components/telemetry-screen";
import { analyticsEpoch, captureProductEvent } from "@/lib/telemetry/analytics";

const INPUT_CLASS =
  "w-full rounded-xl border border-border bg-background/60 px-3.5 py-2.5 text-base text-foreground transition-colors placeholder:text-muted-foreground focus:border-emerald-400 focus:outline-none focus-visible:ring-2 focus-visible:ring-emerald-300 focus-visible:ring-offset-2 focus-visible:ring-offset-background read-only:opacity-70 sm:text-sm";

const LINK_CLASS =
  "inline-flex items-center font-semibold text-emerald-400 underline decoration-emerald-400/40 underline-offset-4 transition-colors hover:text-emerald-300 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-300 focus-visible:ring-offset-2 focus-visible:ring-offset-background";

/**
 * Outcome tone is presentation only: every branch keeps its exact copy, order
 * and live region, and the returned action result still drives behavior.
 */
function resultTone(result: FirstSiteActionResult): string {
  if (result === "completed") return "text-emerald-300";
  if (result === "invalid" || result === "denied") return "text-rose-300";
  if (result === "blocked" || result === "uncertain") return "text-amber-300";
  return "text-muted-foreground";
}

export function FirstSiteForm({ timezone, sessionRevision }: { timezone: string; sessionRevision: string | null }) {
  const router = useRouter();
  const [name, setName] = useState("");
  const [zone, setZone] = useState(timezone);
  const [pending, setPending] = useState(false);
  const [result, setResult] = useState<FirstSiteActionResult | null>(null);
  async function submit(formData: FormData) {
    if (pending) return;
    const epoch = analyticsEpoch();
    captureProductEvent({ event: "first_site_submit_attempted" }, epoch);
    setPending(true);
    try {
      const outcome = await createFirstSiteAction(formData);
      setResult(outcome);
      if (outcome === "completed") {
        captureProductEvent({ event: "first_site_completion_observed" }, epoch);
        router.replace("/dashboard");
        router.refresh();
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
      className="space-y-6 rounded-2xl border border-border bg-card p-5 sm:p-6"
    >
      <p className="text-sm leading-relaxed text-muted-foreground">
        Password changed. Next: create your first site. Gymtrack will activate
        your organization when all checks pass.
      </p>
      <div className="space-y-4">
        <label className="block space-y-2">
          <span className="text-sm font-medium text-foreground">Site name</span>
          <input
            autoComplete="organization"
            className={INPUT_CLASS}
            name="name"
            required
            maxLength={150}
            value={name}
            onChange={(event) => setName(event.target.value)}
            readOnly={pending}
          />
        </label>
        <label className="block space-y-2">
          <span className="text-sm font-medium text-foreground">Timezone</span>
          <input
            aria-describedby="timezone-help"
            className={INPUT_CLASS}
            name="timezone"
            maxLength={50}
            value={zone}
            onChange={(event) => setZone(event.target.value)}
            readOnly={pending}
          />
          <span
            className="block text-sm leading-relaxed text-muted-foreground"
            id="timezone-help"
          >
            Defaults to {timezone}. You may enter another valid timezone, such as
            Europe/Paris.
          </span>
        </label>
      </div>
      {result ? (
        <p
          role="status"
          aria-live="polite"
          className={`text-sm leading-relaxed ${resultTone(result)}`}
        >
          {result === "invalid"
            ? "Enter a site name and a valid timezone. Your input has been kept."
            : result === "denied"
              ? "Access changed. Sign in again or contact your administrator."
              : result === "blocked"
                ? "Setup needs administrator review. No additional site was created."
                : result === "completed"
                  ? "Site created. Opening your workspace…"
                  : "The result could not be confirmed. Check setup status before retrying; retry with the same details to recover safely."}
        </p>
      ) : null}
      <div className="flex flex-wrap items-center gap-x-5 gap-y-3 border-t border-border pt-5">
        <button
          className="inline-flex items-center justify-center rounded-xl bg-emerald-500 px-5 py-2.5 font-semibold text-slate-950 transition-colors hover:bg-emerald-400 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-300 focus-visible:ring-offset-2 focus-visible:ring-offset-background disabled:cursor-wait disabled:opacity-60"
          disabled={pending || result === "completed"}
          type="submit"
        >
          {pending ? "Creating site…" : "Create first site"}
        </button>
        <a className={LINK_CLASS} href="/onboarding/first-site">
          Check setup status
        </a>
      </div>
    </form></>
  );
}
