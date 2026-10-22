"use client";
import { useState } from "react";
import { useRouter } from "next/navigation";
import type { FirstSiteActionResult } from "@/lib/api/first-site";
import { createFirstSiteAction } from "./actions";

export function FirstSiteForm({ timezone }: { timezone: string }) {
  const router = useRouter();
  const [name, setName] = useState("");
  const [zone, setZone] = useState(timezone);
  const [pending, setPending] = useState(false);
  const [result, setResult] = useState<FirstSiteActionResult | null>(null);
  async function submit(formData: FormData) {
    if (pending) return;
    setPending(true);
    try {
      const outcome = await createFirstSiteAction(formData);
      setResult(outcome);
      if (outcome === "completed") {
        router.replace("/dashboard");
        router.refresh();
      }
    } catch {
      setResult("uncertain");
    } finally {
      setPending(false);
    }
  }
  return (
    <form aria-busy={pending} action={submit} className="max-w-xl space-y-5">
      <p className="text-sm text-slate-300">
        Password changed. Next: create your first site. Gymtrack will activate
        your organization when all checks pass.
      </p>
      <label className="block space-y-2">
        <span>Site name</span>
        <input
          autoComplete="organization"
          className="w-full rounded-lg border border-slate-600 bg-slate-950 px-3 py-2"
          name="name"
          required
          maxLength={150}
          value={name}
          onChange={(event) => setName(event.target.value)}
          readOnly={pending}
        />
      </label>
      <label className="block space-y-2">
        <span>Timezone</span>
        <input
          aria-describedby="timezone-help"
          className="w-full rounded-lg border border-slate-600 bg-slate-950 px-3 py-2"
          name="timezone"
          maxLength={50}
          value={zone}
          onChange={(event) => setZone(event.target.value)}
          readOnly={pending}
        />
        <span className="block text-sm text-slate-400" id="timezone-help">
          Defaults to {timezone}. You may enter another valid timezone, such as
          Europe/Paris.
        </span>
      </label>
      {result ? (
        <p role="status" aria-live="polite" className="text-sm text-slate-200">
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
      <div className="flex flex-wrap gap-4 items-center">
        <button
          className="rounded-lg bg-emerald-700 px-4 py-2 font-semibold disabled:opacity-60"
          disabled={pending || result === "completed"}
          type="submit"
        >
          {pending ? "Creating site…" : "Create first site"}
        </button>
        <a className="underline" href="/onboarding/first-site">
          Check setup status
        </a>
      </div>
    </form>
  );
}
