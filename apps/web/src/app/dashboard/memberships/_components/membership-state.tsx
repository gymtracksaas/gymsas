import Link from "next/link";
import type { CustomerFailure } from "@/lib/api/customer-api";
import { membershipFailureMessage } from "../contracts";
import { WorkspaceScopeClear } from "../../_components/dashboard-shell";

export function MembershipFailure({ failure, message }: { failure: CustomerFailure; message?: string }) {
  return <><WorkspaceScopeClear /><main className="min-h-screen bg-background px-4 py-10 text-foreground"><section className="mx-auto max-w-2xl rounded-2xl border border-border bg-card p-6" role="alert"><h1 className="text-xl font-semibold">Memberships unavailable</h1><p className="mt-2 text-sm text-foreground/80">{message ?? membershipFailureMessage(failure)}</p><Link className="mt-4 inline-block text-primary underline" href="/dashboard" prefetch={false}>Return to dashboard</Link></section></main></>;
}
