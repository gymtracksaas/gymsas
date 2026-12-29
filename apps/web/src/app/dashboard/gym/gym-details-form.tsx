"use client";

import { useRouter } from "next/navigation";
import { useState, type FormEvent } from "react";

import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { cn } from "@/lib/utils";
import { currentSessionRevision } from "@/lib/auth/session-revision";
import { markDashboardDataChanged } from "@/lib/view-data/route-freshness";
import {
  GYM_ADDRESS_MAX_LENGTH,
  GYM_NAME_MAX_LENGTH,
  validateGymDetailsInput,
  type GymDetails,
  type SaveGymDetailsAction,
} from "./contracts";

export function GymDetailsForm({
  organizationId,
  initial,
  readOnly,
  saveAction,
}: {
  organizationId: string;
  initial: GymDetails;
  readOnly: boolean;
  saveAction: SaveGymDetailsAction;
}) {
  const router = useRouter();
  const [saved, setSaved] = useState<GymDetails>(initial);
  const [name, setName] = useState(initial.name);
  const [phone, setPhone] = useState(initial.phone ?? "");
  const [address, setAddress] = useState(initial.address ?? "");
  const [pending, setPending] = useState(false);
  const [fieldError, setFieldError] = useState<{ field: "name" | "phone" | "address"; message: string } | null>(null);
  const [formError, setFormError] = useState<string | null>(null);
  const [statusMessage, setStatusMessage] = useState<string | null>(null);

  const dirty =
    !readOnly &&
    (name !== saved.name || phone !== (saved.phone ?? "") || address !== (saved.address ?? ""));

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (pending || readOnly) return;

    setFieldError(null);
    setFormError(null);
    setStatusMessage(null);

    const checked = validateGymDetailsInput({ name, phone, address });
    if (!checked.ok) {
      setFieldError({ field: checked.field, message: checked.message });
      return;
    }

    setPending(true);
    try {
      const result = await saveAction(organizationId, { name, phone, address });
      if (!result.ok) {
        if (result.field) {
          setFieldError({ field: result.field, message: result.message });
        } else {
          setFormError(result.message);
        }
        return;
      }
      setSaved(result.details);
      setName(result.details.name);
      setPhone(result.details.phone ?? "");
      setAddress(result.details.address ?? "");
      setStatusMessage("Les informations de votre salle ont été enregistrées.");
      markDashboardDataChanged({ sessionRevision: currentSessionRevision(), organizationId });
      router.refresh();
    } catch {
      setFormError("Rien n’a été enregistré. Réessayez dans un instant.");
    } finally {
      setPending(false);
    }
  }

  return (
    <Card className="rounded-2xl p-5 sm:p-6">
      <form className="flex flex-col gap-5" noValidate onSubmit={handleSubmit}>
        <div className="flex flex-col gap-1">
          <h2 className="text-base font-semibold">Coordonnées de la salle</h2>
          <p className="text-sm text-muted-foreground">
            Le nom apparaît dans l’application, les nouveaux reçus et les messages WhatsApp.
          </p>
        </div>

        <div className="flex flex-col gap-2">
          <Label htmlFor="gym-name">Nom de la salle</Label>
          <Input
            aria-describedby={fieldError?.field === "name" ? "gym-name-error" : "gym-name-hint"}
            aria-invalid={fieldError?.field === "name" || undefined}
            autoComplete="organization"
            className="min-h-11"
            disabled={readOnly || pending}
            id="gym-name"
            maxLength={GYM_NAME_MAX_LENGTH}
            name="name"
            onChange={(event) => {
              setName(event.target.value);
              if (fieldError?.field === "name") setFieldError(null);
            }}
            required
            value={name}
          />
          {fieldError?.field === "name" ? (
            <p className="text-sm text-destructive" id="gym-name-error" role="alert">
              {fieldError.message}
            </p>
          ) : (
            <p className="text-xs text-muted-foreground" id="gym-name-hint">
              Modifier le nom ne change pas les reçus déjà enregistrés.
            </p>
          )}
        </div>

        <div className="flex flex-col gap-2">
          <Label htmlFor="gym-phone">Téléphone (facultatif)</Label>
          <Input
            aria-describedby={fieldError?.field === "phone" ? "gym-phone-error" : "gym-phone-hint"}
            aria-invalid={fieldError?.field === "phone" || undefined}
            autoComplete="tel"
            className="min-h-11"
            disabled={readOnly || pending}
            id="gym-phone"
            inputMode="tel"
            name="phone"
            onChange={(event) => {
              setPhone(event.target.value);
              if (fieldError?.field === "phone") setFieldError(null);
            }}
            placeholder="06 12 34 56 78"
            value={phone}
          />
          {fieldError?.field === "phone" ? (
            <p className="text-sm text-destructive" id="gym-phone-error" role="alert">
              {fieldError.message}
            </p>
          ) : (
            <p className="text-xs text-muted-foreground" id="gym-phone-hint">
              Les numéros marocains (06, 07, 05, 00212…) sont enregistrés automatiquement au format +212…
            </p>
          )}
        </div>

        <div className="flex flex-col gap-2">
          <Label htmlFor="gym-address">Adresse (facultative)</Label>
          <textarea
            aria-describedby={fieldError?.field === "address" ? "gym-address-error" : "gym-address-hint"}
            aria-invalid={fieldError?.field === "address" || undefined}
            className={cn("flex min-h-24 w-full rounded-md border border-input bg-transparent px-3 py-2 text-base shadow-xs transition-[color,box-shadow] outline-none placeholder:text-muted-foreground focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-ring/50 disabled:cursor-not-allowed disabled:opacity-50 md:text-sm")}
            disabled={readOnly || pending}
            id="gym-address"
            maxLength={GYM_ADDRESS_MAX_LENGTH}
            name="address"
            onChange={(event) => {
              setAddress(event.target.value);
              if (fieldError?.field === "address") setFieldError(null);
            }}
            placeholder="Ex. 14 boulevard Zerktouni, Casablanca"
            rows={3}
            value={address}
          />
          {fieldError?.field === "address" ? (
            <p className="text-sm text-destructive" id="gym-address-error" role="alert">
              {fieldError.message}
            </p>
          ) : (
            <p className="text-xs text-muted-foreground" id="gym-address-hint">
              {address.trim().length > 0
                ? `${address.trim().length} / ${GYM_ADDRESS_MAX_LENGTH} caractères`
                : "Aucune adresse renseignée."}
            </p>
          )}
        </div>

        {formError ? (
          <p className="text-sm text-destructive" role="alert">
            {formError}
          </p>
        ) : null}

        {statusMessage ? (
          <p className="text-sm text-emerald-700 dark:text-emerald-400" role="status">
            {statusMessage}
          </p>
        ) : null}

        {!readOnly ? (
          <div className="flex flex-wrap items-center gap-3 pt-1">
            <Button className="min-h-11" disabled={pending || !dirty} type="submit">
              {pending ? "Enregistrement…" : "Enregistrer"}
            </Button>
          </div>
        ) : null}
      </form>
    </Card>
  );
}
