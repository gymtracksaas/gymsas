import type { DemoRequestField } from "../demo-requests/validation.ts";

/**
 * French view copy for the public "Demander une démo" journey.
 *
 * The approved D5 meaning is a request for review: no scheduled appointment,
 * no calendar slot, no approval and no email delivery is promised anywhere in
 * this copy.
 */

export interface DemoRequestFieldSpec {
  readonly id: string;
  readonly name: DemoRequestField;
  readonly label: string;
  readonly type: "text" | "email" | "tel";
  readonly autoComplete: string;
  readonly placeholder: string;
  readonly inputMode?: "email" | "tel";
  readonly hint?: string;
}

export const DEMO_REQUEST_FIELD_SPECS: readonly DemoRequestFieldSpec[] = [
  {
    id: "demo-full-name",
    name: "fullName",
    label: "Nom complet",
    type: "text",
    autoComplete: "name",
    placeholder: "Par exemple Salma El Amrani",
  },
  {
    id: "demo-email",
    name: "email",
    label: "Adresse e-mail",
    type: "email",
    autoComplete: "email",
    inputMode: "email",
    placeholder: "vous@exemple.ma",
  },
  {
    id: "demo-phone",
    name: "phone",
    label: "Téléphone",
    type: "tel",
    autoComplete: "tel",
    inputMode: "tel",
    placeholder: "06 12 34 56 78",
    hint: "Par exemple 06 12 34 56 78 ou +212 6 12 34 56 78.",
  },
  {
    id: "demo-gym-name",
    name: "gymName",
    label: "Nom de la salle",
    type: "text",
    autoComplete: "organization",
    placeholder: "Par exemple Atlas Gym",
  },
];

export const DEMO_REQUEST_PAGE_COPY = {
  eyebrow: "Gymtrack",
  title: "Demander une démo",
  lead: "Présentez votre salle à l’équipe Gymtrack. Nous examinerons votre demande et vous recontacterons.",
  note: "Cette demande ne crée pas de compte ni d’accès à Gymtrack, et aucun rendez-vous n’est confirmé automatiquement.",
  requiredNote: "Tous les champs sont obligatoires.",
} as const;

export const DEMO_REQUEST_SUCCESS_COPY = {
  status: "Demande envoyée",
  title: "Nous avons bien reçu votre demande",
  description:
    "Notre équipe examinera votre demande et vous recontactera. Aucun rendez-vous n’est confirmé à ce stade.",
} as const;

export function submitButtonLabel(pending: boolean): string {
  return pending ? "Envoi en cours…" : "Envoyer ma demande";
}

export function fieldErrorMessage(
  field: DemoRequestField,
  code: "REQUIRED" | "INVALID" | "TOO_LONG",
): string {
  if (code === "REQUIRED") return "Ce champ est obligatoire.";
  if (code === "TOO_LONG") return "Ce champ est trop long.";
  if (field === "email") return "Saisissez une adresse e-mail valide.";
  if (field === "phone") return "Saisissez un numéro de téléphone valide.";
  return "Vérifiez ce champ.";
}

export function unknownFieldMessage(): string {
  return "La demande contient un champ non pris en charge. Rechargez la page et réessayez.";
}

export function conflictMessage(): string {
  return "Cette tentative a déjà été utilisée avec d’autres informations. Vérifiez vos informations puis réessayez.";
}

export function payloadTooLargeMessage(): string {
  return "La demande est trop volumineuse. Raccourcissez les champs puis réessayez.";
}

export function rateLimitMessage(retryAfterSeconds: number): string {
  const minutes = Math.max(1, Math.ceil(retryAfterSeconds / 60));
  return `Trop de demandes ont été envoyées. Réessayez dans ${minutes} minute${minutes > 1 ? "s" : ""}.`;
}

export function serviceFailureMessage(): string {
  return "Nous n’avons pas pu confirmer l’envoi de votre demande. Réessayez dans quelques instants avec les mêmes informations : la même demande ne sera pas dupliquée.";
}
