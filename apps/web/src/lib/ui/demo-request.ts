import type { DemoRequestField } from "../demo-requests/validation.ts";

export const TRIAL_REQUEST_PATH = "/free-trial";
export const TRIAL_REQUEST_LABEL = "Commencer l’essai gratuit de 14 jours";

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
  title: "Essai gratuit de 14 jours",
  lead: "Indiquez vos coordonnées et le nom de votre salle. Une personne de notre équipe vérifie chaque demande.",
  note: "Si votre demande est acceptée, vous recevez votre accès par e-mail.",
  requiredNote: "Tous les champs sont obligatoires.",
} as const;

export const DEMO_REQUEST_SUCCESS_COPY = {
  status: "Demande envoyée",
  title: "Nous avons bien reçu votre demande",
  description:
    "Une personne de notre équipe va la vérifier. Si elle est acceptée, vous recevrez votre accès à l’adresse e-mail indiquée.",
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
