import { AppScreen } from "@/components/app-screen";
import { APP_EYEBROW } from "@/lib/ui/presentation";

export default function PlansLoading() {
  return <AppScreen eyebrow={APP_EYEBROW} title="Loading plans" lead="Plans for the selected organization are loading." width="wide">
    <p aria-live="polite" className="rounded-xl border border-slate-800 bg-slate-900 px-4 py-4 text-sm text-slate-300">Please wait…</p>
  </AppScreen>;
}
