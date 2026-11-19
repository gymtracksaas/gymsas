import Link from "next/link";
import type { ReactNode } from "react";
import type { CustomerFailure } from "@/lib/api/customer-api";
import { membershipFailureMessage } from "../contracts";
import { WorkspaceScopeClear } from "../../_components/dashboard-shell";

export function MembershipShell({ organizationId, title, children }: { organizationId: string; title: string; children: ReactNode }) {
  return <>
    <WorkspaceScopeClear />
    <main className="min-h-screen bg-slate-950 px-4 py-6 text-white sm:px-6 sm:py-10"><div className="mx-auto flex w-full max-w-5xl flex-col gap-6">
    <header className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-800 pb-5"><div><p className="text-xs font-semibold uppercase tracking-[0.2em] text-emerald-400">Gymtrack workspace</p><h1 className="mt-2 text-2xl font-semibold">{title}</h1></div><Link className="text-sm text-emerald-300 underline" href={`/dashboard?organization=${encodeURIComponent(organizationId)}`}>Dashboard</Link></header>
    {children}
  </div></main>
  </>;
}

export function MembershipFailure({ failure, message }: { failure: CustomerFailure; message?: string }) {
  return <><WorkspaceScopeClear /><main className="min-h-screen bg-slate-950 px-4 py-10 text-white"><section className="mx-auto max-w-2xl rounded-2xl border border-slate-800 bg-slate-900 p-6" role="alert"><h1 className="text-xl font-semibold">Memberships unavailable</h1><p className="mt-2 text-sm text-slate-300">{message ?? membershipFailureMessage(failure)}</p><Link className="mt-4 inline-block text-emerald-300 underline" href="/dashboard">Return to dashboard</Link></section></main></>;
}
