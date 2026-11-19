/**
 * Create-organization form fields (GYM-32).
 *
 * One dependency-free module owns the create form's field list, its limits and
 * its local validation, so the same facts drive the rendered inputs, the
 * Server Action's own re-check and the unit tests. It imports nothing because
 * the form is a Client Component and `lib/api/admin.ts` is server-only.
 *
 * Every rule here is UX. Gymtrack's Admin API re-validates all of them and stays
 * the authoritative business boundary — in particular slug *uniqueness*, which
 * this module deliberately does not attempt: a duplicate slug is only ever
 * discovered from the backend's 409.
 *
 * The limits and the slug shape mirror `SLUG_SHAPE` and the accepted fields of
 * `buildCreateOrganizationBody()` in `lib/api/admin.ts`, and
 * `create-organization-fields.test.mjs` asserts they still agree, so the copy
 * cannot drift away from the contract it mirrors.
 */

/** Field names the browser is allowed to submit. */
export const CREATE_ORGANIZATION_FIELD_NAMES = [
  "name",
  "slug",
  "phone",
  "email",
  "timezone",
] as const;

export type CreateOrganizationFieldName = (typeof CREATE_ORGANIZATION_FIELD_NAMES)[number];

export const CREATE_ORGANIZATION_NAME_MAX_LENGTH = 150;
export const CREATE_ORGANIZATION_SLUG_MAX_LENGTH = 100;
export const CREATE_ORGANIZATION_PHONE_MAX_LENGTH = 30;
export const CREATE_ORGANIZATION_EMAIL_MAX_LENGTH = 255;
export const CREATE_ORGANIZATION_TIMEZONE_MAX_LENGTH = 50;

/** `pattern` attribute value for the slug input. */
export const CREATE_ORGANIZATION_SLUG_PATTERN = "[a-z0-9]+(?:-[a-z0-9]+)*";

/** Same shape as `SLUG_SHAPE` in `lib/api/admin.ts`. */
export const CREATE_ORGANIZATION_SLUG_SHAPE = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

export const CREATE_ORGANIZATION_SLUG_HINT =
  "Lowercase letters, numbers, and single hyphens. It becomes the organization's permanent address and cannot be changed later.";

export const CREATE_ORGANIZATION_EMAIL_HINT =
  "Where Gymtrack points the gym's contact address. Leave it blank to skip.";

export const CREATE_ORGANIZATION_PHONE_HINT =
  "Contact number for the gym. Leave it blank to skip.";

export const CREATE_ORGANIZATION_TIMEZONE_HINT =
  "IANA timezone name, for example Africa/Casablanca. Sites created for this organization inherit it.";

/**
 * Timezone the form offers by default. Gymtrack also accepts a blank timezone
 * and applies its own default; the value is only a starting point the Admin can
 * edit.
 */
export const CREATE_ORGANIZATION_DEFAULT_TIMEZONE = "Africa/Casablanca";

export interface CreateOrganizationFieldDescriptor {
  readonly name: CreateOrganizationFieldName;
  readonly label: string;
  readonly inputType: "text" | "tel" | "email";
  readonly required: boolean;
  readonly maxLength: number;
  readonly pattern?: string;
  readonly autoComplete?: string;
  readonly hint: string;
  /** Rendered as the input's `defaultValue` on the first paint. */
  readonly defaultValue?: string;
}

/**
 * The complete field list, keyed by field name so a lookup cannot silently bind
 * the wrong descriptor to an input.
 *
 * There is no lifecycle field: a new organization is always created in
 * `provisioning` by the API, and no browser input can change that.
 */
const FIELD_DESCRIPTORS: Readonly<
  Record<CreateOrganizationFieldName, CreateOrganizationFieldDescriptor>
> = {
  name: {
    name: "name",
    label: "Organization name",
    inputType: "text",
    required: true,
    maxLength: CREATE_ORGANIZATION_NAME_MAX_LENGTH,
    autoComplete: "organization",
    hint: "The name shown to the gym's staff and members.",
  },
  slug: {
    name: "slug",
    label: "Slug",
    inputType: "text",
    required: true,
    maxLength: CREATE_ORGANIZATION_SLUG_MAX_LENGTH,
    pattern: CREATE_ORGANIZATION_SLUG_PATTERN,
    autoComplete: "off",
    hint: CREATE_ORGANIZATION_SLUG_HINT,
  },
  phone: {
    name: "phone",
    label: "Contact phone (optional)",
    inputType: "tel",
    required: false,
    maxLength: CREATE_ORGANIZATION_PHONE_MAX_LENGTH,
    autoComplete: "tel",
    hint: CREATE_ORGANIZATION_PHONE_HINT,
  },
  email: {
    name: "email",
    label: "Contact email (optional)",
    inputType: "email",
    required: false,
    maxLength: CREATE_ORGANIZATION_EMAIL_MAX_LENGTH,
    autoComplete: "email",
    hint: CREATE_ORGANIZATION_EMAIL_HINT,
  },
  timezone: {
    name: "timezone",
    label: "Timezone",
    inputType: "text",
    required: true,
    maxLength: CREATE_ORGANIZATION_TIMEZONE_MAX_LENGTH,
    autoComplete: "off",
    defaultValue: CREATE_ORGANIZATION_DEFAULT_TIMEZONE,
    hint: CREATE_ORGANIZATION_TIMEZONE_HINT,
  },
};

export const CREATE_ORGANIZATION_FIELDS: readonly CreateOrganizationFieldDescriptor[] =
  CREATE_ORGANIZATION_FIELD_NAMES.map((name) => FIELD_DESCRIPTORS[name]);

/** Descriptor for one field, looked up by name rather than by array position. */
export function organizationField(
  name: CreateOrganizationFieldName,
): CreateOrganizationFieldDescriptor {
  return FIELD_DESCRIPTORS[name];
}

// ---------------------------------------------------------------------------
// Values and validation
// ---------------------------------------------------------------------------

export type CreateOrganizationValues = Readonly<Record<CreateOrganizationFieldName, string>>;

export const EMPTY_CREATE_ORGANIZATION_VALUES: CreateOrganizationValues = {
  name: "",
  slug: "",
  phone: "",
  email: "",
  timezone: CREATE_ORGANIZATION_DEFAULT_TIMEZONE,
};

export interface CreateOrganizationFieldError {
  readonly name: CreateOrganizationFieldName;
  readonly message: string;
}

export interface CreateOrganizationFormResult {
  /** Trimmed values, echoed back so a recoverable failure keeps the input. */
  readonly values: CreateOrganizationValues;
  readonly fieldErrors: readonly CreateOrganizationFieldError[];
  readonly isValid: boolean;
}

function text(value: unknown): string {
  return typeof value === "string" ? value.trim() : "";
}

/** IANA check, matching how the API accepts a timezone. */
export function isSupportedTimezone(value: string): boolean {
  if (value.length === 0 || value.length > CREATE_ORGANIZATION_TIMEZONE_MAX_LENGTH) {
    return false;
  }
  try {
    new Intl.DateTimeFormat("en", { timeZone: value });
    return true;
  } catch {
    return false;
  }
}

/**
 * Derive a slug from an organization name.
 *
 * Always returns either an empty string or a value matching
 * `CREATE_ORGANIZATION_SLUG_SHAPE`, so what the button writes into the slug
 * input can never be rejected by the input's own `pattern`. Length is capped
 * at the same limit the API enforces. Accents are folded the way JavaScript
 * folds them, which is close enough for a suggestion the Admin can edit.
 */
export function slugifyOrganizationName(value: string): string {
  return text(value)
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^a-z0-9]+/g, "-")
    // The `+` above already collapses every run of invalid characters to a single
    // hyphen, so at most ONE hyphen can remain at each end. Trimming exactly one
    // keeps this linear: `/^-+|-+$/` is a two-alternative pattern whose failure
    // path can be super-linear (Sonar typescript:S8786).
    .replace(/^-/, "")
    .replace(/-$/, "")
    .slice(0, CREATE_ORGANIZATION_SLUG_MAX_LENGTH)
    // Truncation can still land on a hyphen, which the length cut above can
    // expose at the end. Still a single optional hyphen, for the same reason.
    .replace(/-$/, "");
}

/**
 * Validate a submitted form.
 *
 * `raw` is read by field name only, so an extra entry — a forged `status`, for
 * instance — is ignored rather than forwarded. That is what keeps lifecycle out
 * of the browser's reach.
 */
export function parseCreateOrganizationForm(raw: Record<string, unknown>): CreateOrganizationFormResult {
  const values: CreateOrganizationValues = {
    name: text(raw["name"]),
    slug: text(raw["slug"]),
    phone: text(raw["phone"]),
    email: text(raw["email"]),
    timezone: text(raw["timezone"]),
  };
  const fieldErrors: CreateOrganizationFieldError[] = [];

  if (values.name.length === 0) {
    fieldErrors.push({ name: "name", message: "Organization name is required." });
  } else if (values.name.length > CREATE_ORGANIZATION_NAME_MAX_LENGTH) {
    fieldErrors.push({
      name: "name",
      message: `Organization name must be ${CREATE_ORGANIZATION_NAME_MAX_LENGTH} characters or fewer.`,
    });
  }

  if (values.slug.length === 0) {
    fieldErrors.push({ name: "slug", message: "Slug is required." });
  } else if (
    !CREATE_ORGANIZATION_SLUG_SHAPE.test(values.slug) ||
    values.slug.length > CREATE_ORGANIZATION_SLUG_MAX_LENGTH
  ) {
    fieldErrors.push({
      name: "slug",
      message: "Slug must be lowercase letters, numbers, and single hyphens.",
    });
  }

  if (
    values.phone.length > 0 &&
    values.phone.length > CREATE_ORGANIZATION_PHONE_MAX_LENGTH
  ) {
    fieldErrors.push({
      name: "phone",
      message: `Contact phone must be ${CREATE_ORGANIZATION_PHONE_MAX_LENGTH} characters or fewer.`,
    });
  }

  if (values.email.length > 0) {
    if (values.email.length > CREATE_ORGANIZATION_EMAIL_MAX_LENGTH) {
      fieldErrors.push({
        name: "email",
        message: `Contact email must be ${CREATE_ORGANIZATION_EMAIL_MAX_LENGTH} characters or fewer.`,
      });
    } else if (!isSupportedEmailShape(values.email)) {
      fieldErrors.push({ name: "email", message: "Contact email must be a valid email address." });
    }
  }

  if (values.timezone.length === 0) {
    fieldErrors.push({ name: "timezone", message: "Timezone is required." });
  } else if (!isSupportedTimezone(values.timezone)) {
    fieldErrors.push({
      name: "timezone",
      message: "Timezone must be an IANA name, for example Africa/Casablanca.",
    });
  }

  return { values, fieldErrors, isValid: fieldErrors.length === 0 };
}

function isSupportedEmailShape(value: string): boolean {
  const at = value.indexOf("@");
  if (at <= 0 || at !== value.lastIndexOf("@")) return false;
  const dot = value.indexOf(".", at + 1);
  if (dot <= at + 1 || dot >= value.length - 1) return false;
  return !/\s/.test(value);
}

/**
 * Read the five permitted fields out of a `FormData`.
 *
 * The allow-list is the whole boundary: anything the browser adds — including a
 * `status` or `currency` entry — is not read, so it cannot reach the API body.
 */
export function readCreateOrganizationFields(formData: FormData): Record<string, unknown> {
  const raw: Record<string, unknown> = {};
  for (const name of CREATE_ORGANIZATION_FIELD_NAMES) {
    raw[name] = formData.get(name);
  }
  return raw;
}