import Link from "next/link";
import type { ReactNode } from "react";
import type { CustomerFailure } from "@/lib/api/customer-api";
import { membershipFailureMessage } from "../contracts";
import { WorkspaceScopeClear } from "../../_components/dashboard-shell";

export function MembershipShell({ organizationId, title, children }: { organizationId: string; title: string; children: ReactNode }) {
  return <>
    <WorkspaceScopeClear />
    <main className="min-h-screen bg-background px-4 py-6 text-foreground sm:px-6 sm:py-10"><div className="mx-auto flex w-full max-w-5xl flex-col gap-6">
    <header className="flex flex-wrap items-center justify-between gap-3 border-b border-border pb-5"><div><p className="text-xs font-semibold uppercase tracking-[0.2em] text-primary">Gymtrack workspace</p><h1 className="mt-2 text-2xl font-semibold">{title}</h1></div><Link className="text-sm text-primary underline" href={`/dashboard?organization=${encodeURIComponent(organizationId)}`}>Dashboard</Link></header>
    {children}
  </div></main>
  </>;
}

export function MembershipFailure({ failure, message }: { failure: CustomerFailure; message?: string }) {
  return <><WorkspaceScopeClear /><main className="min-h-screen bg-background px-4 py-10 text-foreground"><section className="mx-auto max-w-2xl rounded-2xl border border-border bg-card p-6" role="alert"><h1 className="text-xl font-semibold">Memberships unavailable</h1><p className="mt-2 text-sm text-foreground/80">{message ?? membershipFailureMessage(failure)}</p><Link className="mt-4 inline-block text-primary underline" href="/dashboard">Return to dashboard</Link></section></main></>;
}
