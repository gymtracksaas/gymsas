import type { ReactNode } from "react";
import Link from "next/link";

import { ActionLink } from "@/components/actions";
import { AppScreen } from "@/components/app-screen";
import type { CustomerFailure } from "@/lib/api/customer-api";
import { APP_EYEBROW } from "@/lib/ui/presentation";
import { planFailureMessage } from "../contracts";
import { WorkspaceScopeClear } from "../../_components/dashboard-shell";

export function PlanFailure({ failure, message }: { failure: CustomerFailure; message?: string }) {
  const auth = failure === "unauthenticated";
  return (
    <>
      <WorkspaceScopeClear />
      <AppScreen eyebrow={APP_EYEBROW} title="Plans are unavailable" lead={message ?? planFailureMessage(failure)} width="wide">
      <div className="flex flex-col gap-3 sm:flex-row">
        <ActionLink emphasis="primary" href={auth ? "/login" : "/dashboard"}>{auth ? "Sign in" : "Back to dashboard"}</ActionLink>
        <ActionLink emphasis="secondary" href="/select-organization">Switch organization</ActionLink>
      </div>
    </AppScreen>
    </>
  );
}

export function PlanShell({ organizationId, title, children }: { organizationId: string; title: string; children: ReactNode }) {
  return (
    <main className="min-h-screen bg-slate-950 px-4 py-8 text-white sm:px-6">
      <div className="mx-auto flex w-full max-w-5xl flex-col gap-6">
        <header className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-800 pb-5">
          <div>
            <p className="text-xs font-semibold uppercase tracking-[0.2em] text-emerald-400">Gymtrack Space</p>
            <h1 className="mt-2 text-2xl font-semibold tracking-tight">{title}</h1>
          </div>
          <nav aria-label="Plans workspace" className="flex flex-wrap gap-2 text-sm">
            <Link className="rounded-lg border border-slate-700 px-3 py-2 text-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-300" href={`/dashboard?organization=${encodeURIComponent(organizationId)}`}>Dashboard</Link>
            <Link className="rounded-lg border border-slate-700 px-3 py-2 text-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-300" href={`/dashboard/members?organization=${encodeURIComponent(organizationId)}`}>Members</Link>
            <Link className="rounded-lg border border-slate-700 px-3 py-2 text-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-300" href="/select-organization">Switch organization</Link>
          </nav>
        </header>
        {children}
      </div>
    </main>
  );
}
