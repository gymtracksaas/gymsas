import Link from "next/link";
import { redirect } from "next/navigation";
import type { CustomerFailure } from "@/lib/api/customer-api";
import { SESSION_INVALIDATED_REAUTH_PATH } from "@/lib/api/workspace-bootstrap";
import { membershipFailureMessage } from "../contracts";
import { WorkspaceScopeClear } from "../../_components/dashboard-shell";

export function MembershipFailure({ clearHref, failure, message, code }: { clearHref?: string; failure: CustomerFailure; message?: string; code?: string }) {
  if (failure === "unauthenticated") redirect(code === "SESSION_INVALIDATED" ? SESSION_INVALIDATED_REAUTH_PATH : "/login");
  return <><WorkspaceScopeClear /><main className="min-h-screen bg-background px-4 py-10 text-foreground"><section className="mx-auto max-w-2xl rounded-2xl border border-border bg-card p-6" role="alert"><h1 className="text-xl font-semibold">Abonnements indisponibles</h1><p className="mt-2 text-sm text-foreground/80">{message ?? membershipFailureMessage(failure)}</p><Link className="mt-4 inline-block text-primary underline" href="/dashboard" prefetch={false}>Retour au tableau de bord</Link>{clearHref ? <Link className="mt-4 ml-5 inline-block text-primary underline" href={clearHref} prefetch={false}>Réinitialiser</Link> : null}</section></main></>;
}
