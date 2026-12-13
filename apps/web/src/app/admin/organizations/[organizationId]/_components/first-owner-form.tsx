"use client";

import { useActionState } from "react";
import { Button } from "@/components/ui/button";
import { submitFirstOwner } from "./first-owner-action";
import type { FirstOwnerStatus } from "./first-owner-data";

export function FirstOwnerForm({ organizationId, eligible, initial }: {
  organizationId: string;
  eligible: boolean;
  initial: FirstOwnerStatus;
}) {
  const [{ result, error }, action, pending] = useActionState(
    submitFirstOwner.bind(null, organizationId),
    { result: initial, error: null },
  );
  const { status, failureCode, deliveryStatus } = result;
  const emailConflict = failureCode === "AUTH_EMAIL_EXISTS";
  const create = eligible && (status === "not_started" || emailConflict);
  const retry = eligible && (status === "claimed" || status === "auth_pending" ||
    status === "reconciliation_required" || failureCode === "AUTH_REQUEST_REJECTED" ||
    failureCode === "PROVISIONING_INTERNAL_ERROR");
  const reissue = status === "finalized" &&
    (deliveryStatus === "pending" || deliveryStatus === "failed" || deliveryStatus === "unknown");
  return (
    <form action={action} className="mt-4 grid max-w-md gap-3" aria-busy={pending}>
      {create && <>
        <label className="grid gap-1 text-sm">Nom
          <input name="name" autoComplete="name" className="rounded-md border bg-background p-2" maxLength={120} required />
        </label>
        <label className="grid gap-1 text-sm">Adresse e-mail
          <input name="email" type="email" autoComplete="email" className="rounded-md border bg-background p-2" maxLength={254} required />
        </label>
        <input type="hidden" name="command" value="create" />
        <Button type="submit" disabled={pending}>Créer un compte propriétaire</Button>
      </>}
      {emailConflict && <p role="alert">Cette adresse e-mail est déjà utilisée. Choisissez une autre adresse.</p>}
      {retry && <>
        <p role="status">La création est en cours ou doit être reprise.</p>
        <input type="hidden" name="command" value="retry" />
        <Button type="submit" disabled={pending}>Reprendre la création</Button>
      </>}
      {status === "finalized" && <p role="status">
        {deliveryStatus === "sent" ? "Compte propriétaire créé. Les identifiants temporaires ont été envoyés."
          : "Compte propriétaire créé. L’envoi des identifiants reste à confirmer."}
      </p>}
      {reissue && <>
        <input type="hidden" name="command" value="reissue" />
        <Button type="submit" disabled={pending}>Réémettre les identifiants</Button>
      </>}
      {!create && !retry && status !== "not_started" && status !== "finalized" && !emailConflict &&
        <p role="alert">La création du compte propriétaire est bloquée.</p>}
      {pending && <p role="status">Traitement en cours…</p>}
      {error && <p role="alert">{error}</p>}
    </form>
  );
}
