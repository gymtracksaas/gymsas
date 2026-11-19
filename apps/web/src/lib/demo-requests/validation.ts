/**
 * Client-side mirror of the four approved Book a Demo fields.
 *
 * The NestJS API remains authoritative: this module only powers immediate,
 * accessible feedback and the Route Handler's bounded shape check. It does not
 * create credentials or write any database row.
 */

export const DEMO_REQUEST_FIELDS = ["fullName", "email", "phone", "gymName"] as const;
export type DemoRequestField = (typeof DEMO_REQUEST_FIELDS)[number];

export interface DemoRequestValues {
  fullName: string;
  email: string;
  phone: string;
  gymName: string;
}

export type DemoRequestFieldErrors = Partial<Record<DemoRequestField, string>>;

export const DEMO_REQUEST_LIMITS = {
  fullName: 120,
  email: 255,
  phone: 16,
  /** Raw typed phone bound before whitespace/separator normalization. */
  phoneInput: 40,
  gymName: 150,
} as const;

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return (
    typeof value === "object" &&
    value !== null &&
    !Array.isArray(value) &&
    Object.getPrototypeOf(value) === Object.prototype
  );
}

export function isDemoRequestBody(value: unknown): value is DemoRequestValues {
  if (!isPlainObject(value)) return false;
  const keys = Object.keys(value);
  if (
    keys.length !== DEMO_REQUEST_FIELDS.length ||
    keys.some((key) => !(DEMO_REQUEST_FIELDS as readonly string[]).includes(key))
  ) {
    return false;
  }
  return DEMO_REQUEST_FIELDS.every((field) => typeof value[field] === "string");
}

export function normalizeDemoValues(values: DemoRequestValues): DemoRequestValues {
  const clean = (value: string) => value.replace(/\s+/g, " ").trim();
  return {
    fullName: clean(values.fullName),
    email: values.email.trim(),
    phone: values.phone.trim(),
    gymName: clean(values.gymName),
  };
}

function validPhone(value: string): boolean {
  const compact = value.replace(/[ ()-]/g, "");
  return /^0[5-7][0-9]{8}$/.test(compact) || /^\+[1-9][0-9]{7,14}$/.test(compact);
}

function validEmail(value: string): boolean {
  if (value.length === 0 || value.length > DEMO_REQUEST_LIMITS.email) return false;
  const parts = value.split("@");
  if (parts.length !== 2) return false;
  const [local, domain] = parts;
  return (
    local.length > 0 &&
    domain.length > 0 &&
    !local.includes(" ") &&
    !domain.includes(" ") &&
    domain.includes(".")
  );
}

/**
 * Client validation. Messages are fixed French copy; no user value is echoed.
 */
export function validateDemoValues(values: DemoRequestValues): {
  ok: boolean;
  errors: DemoRequestFieldErrors;
} {
  const normalized = normalizeDemoValues(values);
  const errors: DemoRequestFieldErrors = {};

  if (normalized.fullName.length === 0) {
    errors.fullName = "Indiquez votre nom complet.";
  } else if (normalized.fullName.length > DEMO_REQUEST_LIMITS.fullName) {
    errors.fullName = "Le nom complet est trop long.";
  }

  if (normalized.email.length === 0) {
    errors.email = "Indiquez votre adresse e-mail.";
  } else if (!validEmail(normalized.email)) {
    errors.email = "Saisissez une adresse e-mail valide.";
  }

  if (normalized.phone.length === 0) {
    errors.phone = "Indiquez votre numéro de téléphone.";
  } else if (values.phone.length > DEMO_REQUEST_LIMITS.phoneInput) {
    // The raw bound applies before trimming, matching the API and the relay.
    errors.phone = "Le numéro de téléphone est trop long.";
  } else if (!validPhone(normalized.phone)) {
    errors.phone = "Saisissez un numéro de téléphone valide, par exemple 06 12 34 56 78.";
  }

  if (normalized.gymName.length === 0) {
    errors.gymName = "Indiquez le nom de votre salle.";
  } else if (normalized.gymName.length > DEMO_REQUEST_LIMITS.gymName) {
    errors.gymName = "Le nom de la salle est trop long.";
  }

  return { ok: Object.keys(errors).length === 0, errors };
}

/** Relay-side bound; the API repeats and owns the full validation. */
export function isBoundedDemoRequestBody(value: unknown): value is DemoRequestValues {
  if (!isDemoRequestBody(value)) return false;
  return Object.keys(overBoundDemoFields(value)).length === 0;
}

/**
 * Which shape-valid fields exceed their raw bound. Returning the field codes
 * lets the relay answer with the same actionable error the API would, instead
 * of a generic form failure.
 */
export function overBoundDemoFields(
  value: DemoRequestValues,
): Partial<Record<DemoRequestField, "TOO_LONG">> {
  const errors: Partial<Record<DemoRequestField, "TOO_LONG">> = {};
  if (value.fullName.length > DEMO_REQUEST_LIMITS.fullName) errors.fullName = "TOO_LONG";
  if (value.email.length > DEMO_REQUEST_LIMITS.email) errors.email = "TOO_LONG";
  if (value.phone.length > DEMO_REQUEST_LIMITS.phoneInput) errors.phone = "TOO_LONG";
  if (value.gymName.length > DEMO_REQUEST_LIMITS.gymName) errors.gymName = "TOO_LONG";
  return errors;
}
