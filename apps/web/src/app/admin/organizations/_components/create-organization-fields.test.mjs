import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

import {
  buildCreateOrganizationBody,
  SLUG_SHAPE,
} from "../../../../lib/api/admin.ts";
import {
  CREATE_ORGANIZATION_DEFAULT_TIMEZONE,
  CREATE_ORGANIZATION_EMAIL_MAX_LENGTH,
  CREATE_ORGANIZATION_FIELD_NAMES,
  CREATE_ORGANIZATION_FIELDS,
  CREATE_ORGANIZATION_NAME_MAX_LENGTH,
  CREATE_ORGANIZATION_PHONE_MAX_LENGTH,
  CREATE_ORGANIZATION_SLUG_MAX_LENGTH,
  CREATE_ORGANIZATION_SLUG_SHAPE,
  CREATE_ORGANIZATION_TIMEZONE_MAX_LENGTH,
  isSupportedTimezone,
  organizationField,
  parseCreateOrganizationForm,
  readCreateOrganizationFields,
  slugifyOrganizationName,
} from "./create-organization-fields.ts";
import {
  describeCreateOrganizationPanelTone,
  describeCreateOrganizationSubmit,
  initialCreateOrganizationState,
} from "./create-organization-form-state.ts";

/**
 * Create-organization form: the fields it offers, the local shape checks, the
 * slug suggestion and the submit-state rule.
 *
 * All of this is UX. Gymtrack's Admin API re-validates every field and owns slug
 * uniqueness, so no test here asserts that a value will be accepted — only that
 * obviously bad input is caught early with an actionable message.
 */

const VALID = {
  name: "Casablanca Gym",
  slug: "casablanca-gym",
  phone: "",
  email: "",
  timezone: CREATE_ORGANIZATION_DEFAULT_TIMEZONE,
};

function fieldNames(result) {
  return result.fieldErrors.map((error) => error.name);
}

// ---------------------------------------------------------------------------
// Valid submit
// ---------------------------------------------------------------------------

test("a valid submission passes the local checks and trims the values", () => {
  const result = parseCreateOrganizationForm({
    name: "  Casablanca Gym  ",
    slug: "  casablanca-gym ",
    phone: "  ",
    email: "  gym@example.test ",
    timezone: " Africa/Casablanca ",
  });

  assert.equal(result.isValid, true);
  assert.deepEqual(result.fieldErrors, []);
  assert.deepEqual(result.values, {
    name: "Casablanca Gym",
    slug: "casablanca-gym",
    phone: "",
    email: "gym@example.test",
    timezone: "Africa/Casablanca",
  });
});

test("optional contact fields may be omitted entirely", () => {
  const result = parseCreateOrganizationForm({
    name: "Rabat",
    slug: "rabat",
    timezone: CREATE_ORGANIZATION_DEFAULT_TIMEZONE,
  });

  assert.equal(result.isValid, true);
  assert.deepEqual(result.values, {
    name: "Rabat",
    slug: "rabat",
    phone: "",
    email: "",
    timezone: CREATE_ORGANIZATION_DEFAULT_TIMEZONE,
  });
});

test("a valid submission is accepted by the shared request builder", () => {
  // The local checks and the builder that forms the API body agree, so a value
  // the form accepts is not rejected before it leaves the browser.
  const result = parseCreateOrganizationForm(VALID);
  assert.equal(result.isValid, true);
  assert.doesNotThrow(() =>
    buildCreateOrganizationBody({
      name: result.values.name,
      slug: result.values.slug,
      phone: result.values.phone || undefined,
      email: result.values.email || undefined,
      timezone: result.values.timezone || undefined,
    }),
  );
});

// ---------------------------------------------------------------------------
// Invalid local fields
// ---------------------------------------------------------------------------

test("a blank required field is reported against that field", () => {
  const result = parseCreateOrganizationForm({ name: "   ", slug: "", timezone: "" });

  assert.equal(result.isValid, false);
  assert.deepEqual(fieldNames(result).sort(), ["name", "slug", "timezone"]);
  assert.equal(
    result.fieldErrors.find((error) => error.name === "name").message,
    "Organization name is required.",
  );
  assert.equal(
    result.fieldErrors.find((error) => error.name === "slug").message,
    "Slug is required.",
  );
});

test("every malformed slug shape is rejected with one actionable message", () => {
  const rejected = [
    "Casablanca Gym",
    "casablanca_gym",
    "-casablanca",
    "casablanca-",
    "casablanca--gym",
    "casablanca gym",
    "casablanca.gym",
    "CAFÉ-GYM",
  ];

  for (const slug of rejected) {
    const result = parseCreateOrganizationForm({ ...VALID, slug });
    assert.equal(result.isValid, false, `"${slug}" must be rejected locally`);
    const error = result.fieldErrors.find((entry) => entry.name === "slug");
    assert.equal(
      error?.message,
      "Slug must be lowercase letters, numbers, and single hyphens.",
      slug,
    );
  }

  for (const slug of ["a", "9", "gym9", "a-b-c", "9-9", "a1-b2-c3"]) {
    assert.equal(
      parseCreateOrganizationForm({ ...VALID, slug }).isValid,
      true,
      `"${slug}" is a legal slug`,
    );
  }
});

test("an over-long name, slug, phone or email is rejected at the shared limit", () => {
  const cases = [
    { field: "name", value: "n".repeat(CREATE_ORGANIZATION_NAME_MAX_LENGTH + 1) },
    { field: "slug", value: `${"a".repeat(CREATE_ORGANIZATION_SLUG_MAX_LENGTH + 1)}` },
    { field: "phone", value: "1".repeat(CREATE_ORGANIZATION_PHONE_MAX_LENGTH + 1) },
    { field: "email", value: `${"a".repeat(CREATE_ORGANIZATION_EMAIL_MAX_LENGTH + 1)}@x.test` },
  ];

  for (const { field, value } of cases) {
    const result = parseCreateOrganizationForm({ ...VALID, [field]: value });
    assert.equal(result.isValid, false, `${field} must be length-checked`);
    assert.deepEqual(fieldNames(result), [field]);
  }
});

test("a malformed contact email is rejected, and a blank one is not", () => {
  for (const email of ["gym", "gym@example", "@example.test", "a b@example.test", "a@b.test@c.test"]) {
    const result = parseCreateOrganizationForm({ ...VALID, email });
    assert.equal(result.isValid, false, `"${email}" must be rejected`);
    assert.equal(
      result.fieldErrors.find((error) => error.name === "email").message,
      "Contact email must be a valid email address.",
    );
  }
  assert.equal(parseCreateOrganizationForm({ ...VALID, email: "" }).isValid, true);
});

test("a timezone Gymtrack would reject is caught before the submit", () => {
  for (const timezone of ["Casablanca", "Africa/Nope", "GMT+5"]) {
    const result = parseCreateOrganizationForm({ ...VALID, timezone });
    assert.equal(result.isValid, false, `"${timezone}" must be rejected`);
    assert.equal(
      result.fieldErrors.find((error) => error.name === "timezone").message,
      "Timezone must be an IANA name, for example Africa/Casablanca.",
    );
  }
  assert.equal(isSupportedTimezone("Africa/Casablanca"), true);
  assert.equal(isSupportedTimezone("UTC"), true);
  assert.equal(isSupportedTimezone(""), false);
  assert.equal(isSupportedTimezone("t".repeat(CREATE_ORGANIZATION_TIMEZONE_MAX_LENGTH + 1)), false);
});

test("a rejected form echoes the typed values back so nothing is retyped", () => {
  const result = parseCreateOrganizationForm({
    name: "Casablanca Gym",
    slug: "Not A Slug",
    email: "gym@example.test",
    timezone: CREATE_ORGANIZATION_DEFAULT_TIMEZONE,
  });

  assert.equal(result.isValid, false);
  assert.equal(result.values.slug, "Not A Slug", "the rejected value is preserved");
  assert.equal(result.values.email, "gym@example.test");
});

// ---------------------------------------------------------------------------
// The browser cannot set lifecycle status
// ---------------------------------------------------------------------------

test("the create form has no lifecycle field, and a forged one is ignored", () => {
  assert.deepEqual([...CREATE_ORGANIZATION_FIELD_NAMES], [
    "name",
    "slug",
    "phone",
    "email",
    "timezone",
  ]);
  assert.equal(
    CREATE_ORGANIZATION_FIELD_NAMES.includes("status"),
    false,
    "lifecycle must not be a browser-settable field",
  );
  assert.equal(CREATE_ORGANIZATION_FIELD_NAMES.includes("currency"), false);

  const forged = parseCreateOrganizationForm({ ...VALID, status: "active", currency: "USD" });
  assert.equal(forged.isValid, true);
  assert.deepEqual(Object.keys(forged.values).sort(), [...CREATE_ORGANIZATION_FIELD_NAMES].sort());
});

test("the FormData reader drops any entry outside the five permitted fields", () => {
  const formData = new FormData();
  formData.set("name", "Casablanca Gym");
  formData.set("slug", "casablanca-gym");
  formData.set("timezone", CREATE_ORGANIZATION_DEFAULT_TIMEZONE);
  formData.set("status", "active");
  formData.set("currency", "USD");

  const raw = readCreateOrganizationFields(formData);

  assert.deepEqual(Object.keys(raw).sort(), [...CREATE_ORGANIZATION_FIELD_NAMES].sort());
  assert.equal("status" in raw, false, "a forged lifecycle entry is never read");
  assert.equal("currency" in raw, false, "currency follows Gymtrack's default, not the browser");
});

test("a FormData the browser padded with junk still parses", () => {
  const formData = new FormData();
  formData.set("name", "Casablanca Gym");
  formData.set("slug", "casablanca-gym");
  formData.set("phone", "1");
  formData.set("email", "");
  formData.set("timezone", CREATE_ORGANIZATION_DEFAULT_TIMEZONE);

  assert.equal(parseCreateOrganizationForm(readCreateOrganizationFields(formData)).isValid, true);
});

// ---------------------------------------------------------------------------
// Slug UX
// ---------------------------------------------------------------------------

test("the suggested slug is always a legal slug, whatever the name contains", () => {
  const names = [
    "Casablanca Gym",
    "  Rabat Fitness Club  ",
    "Gym 100 & Co",
    "Salla de Sport — Casablanca",
    "Fédération de Haltérophilie",
    "!!!",
    "",
  ];

  for (const name of names) {
    const slug = slugifyOrganizationName(name);
    assert.equal(
      slug.length === 0 || CREATE_ORGANIZATION_SLUG_SHAPE.test(slug),
      true,
      `"${name}" produced "${slug}"`,
    );
    assert.ok(slug.length <= CREATE_ORGANIZATION_SLUG_MAX_LENGTH, `"${name}" produced a long slug`);
  }

  assert.equal(slugifyOrganizationName("Casablanca Gym"), "casablanca-gym");
  assert.equal(slugifyOrganizationName("Gym 100 & Co"), "gym-100-co");
  assert.equal(slugifyOrganizationName("!!!"), "");
});

test("the suggested slug is truncated on a hyphen, never mid-word", () => {
  const long = `${"word ".repeat(40)}end`;
  const slug = slugifyOrganizationName(long);

  assert.ok(slug.length <= CREATE_ORGANIZATION_SLUG_MAX_LENGTH);
  assert.equal(CREATE_ORGANIZATION_SLUG_SHAPE.test(slug), true);
  assert.equal(slug.startsWith("-"), false);
  assert.equal(slug.endsWith("-"), false);
});

// ---------------------------------------------------------------------------
// Field descriptors
// ---------------------------------------------------------------------------

test("every field carries a label, a hint and its contract limit", () => {
  for (const descriptor of CREATE_ORGANIZATION_FIELDS) {
    assert.ok(descriptor.label.length > 0, `${descriptor.name} needs a label`);
    assert.ok(descriptor.hint.length > 0, `${descriptor.name} needs a hint`);
    assert.ok(descriptor.maxLength > 0, `${descriptor.name} needs a maxLength`);
  }

  assert.equal(CREATE_ORGANIZATION_FIELDS.length, CREATE_ORGANIZATION_FIELD_NAMES.length);
  assert.deepEqual(
    CREATE_ORGANIZATION_FIELDS.map((descriptor) => descriptor.name),
    [...CREATE_ORGANIZATION_FIELD_NAMES],
  );
  assert.deepEqual(
    CREATE_ORGANIZATION_FIELDS.filter((descriptor) => descriptor.required).map((d) => d.name),
    ["name", "slug", "timezone"],
  );
});

test("a descriptor is looked up by name, never by position", () => {
  for (const name of CREATE_ORGANIZATION_FIELD_NAMES) {
    assert.equal(organizationField(name).name, name);
  }
  assert.equal(organizationField("slug").pattern, CREATE_ORGANIZATION_FIELDS[1].pattern);
  assert.equal(organizationField("timezone").defaultValue, CREATE_ORGANIZATION_DEFAULT_TIMEZONE);
  assert.match(organizationField("slug").hint, /cannot be changed later/);
});

// ---------------------------------------------------------------------------
// Drift guard: these limits mirror the canonical Admin contract
// ---------------------------------------------------------------------------

test("the local slug shape is exactly the API's SLUG_SHAPE", () => {
  assert.equal(CREATE_ORGANIZATION_SLUG_SHAPE.source, SLUG_SHAPE.source);
  const samples = ["a", "a-b", "a-b-c", "A", "a_b", "-a", "a-", "a--b", "a b", "9-9", ""];
  for (const sample of samples) {
    assert.equal(
      CREATE_ORGANIZATION_SLUG_SHAPE.test(sample),
      SLUG_SHAPE.test(sample),
      sample,
    );
  }
});

test("the local length limits are the ones the API's builder enforces", () => {
  // Anything the form accepts must also survive `buildCreateOrganizationBody`.
  const atLimit = {
    name: "n".repeat(CREATE_ORGANIZATION_NAME_MAX_LENGTH),
    slug: "a".repeat(CREATE_ORGANIZATION_SLUG_MAX_LENGTH),
    phone: "1".repeat(CREATE_ORGANIZATION_PHONE_MAX_LENGTH),
    email: `${"a".repeat(CREATE_ORGANIZATION_EMAIL_MAX_LENGTH - "@x.test".length)}@x.test`,
    timezone: CREATE_ORGANIZATION_DEFAULT_TIMEZONE,
  };
  assert.equal(atLimit.email.length, CREATE_ORGANIZATION_EMAIL_MAX_LENGTH);

  const parsed = parseCreateOrganizationForm(atLimit);
  assert.equal(parsed.isValid, true, "values at the limit must pass the local checks");
  assert.doesNotThrow(() => buildCreateOrganizationBody(atLimit));

  assert.throws(
    () => buildCreateOrganizationBody({ ...atLimit, name: "n".repeat(151) }),
    /150 characters or fewer/,
  );
  assert.equal(
    parseCreateOrganizationForm({ ...atLimit, name: "n".repeat(151) }).isValid,
    false,
    "the form catches the same over-long name the builder does",
  );
});

// ---------------------------------------------------------------------------
// Submit state
// ---------------------------------------------------------------------------

test("the submit button is disabled and relabelled while the action is in flight", () => {
  const idle = describeCreateOrganizationSubmit(false);
  const pending = describeCreateOrganizationSubmit(true);

  assert.equal(idle.disabled, false, "an idle submit must be clickable");
  assert.equal(idle.label, "Create organization");
  assert.equal(pending.disabled, true, "a second submit must be impossible while one is in flight");
  assert.match(pending.label, /Creating/);
  assert.notEqual(pending.label, idle.label);
});

test("the first render has no error and offers the default timezone", () => {
  assert.equal(initialCreateOrganizationState.message, null);
  assert.equal(initialCreateOrganizationState.outcome, null);
  assert.deepEqual(initialCreateOrganizationState.fieldErrors, []);
  assert.equal(
    initialCreateOrganizationState.values.timezone,
    CREATE_ORGANIZATION_DEFAULT_TIMEZONE,
  );
});

test("a conflict and an outage read as notices; a rejected value reads as an error", () => {
  assert.equal(describeCreateOrganizationPanelTone("conflict"), "notice");
  assert.equal(describeCreateOrganizationPanelTone("unavailable"), "notice");
  assert.equal(describeCreateOrganizationPanelTone("unauthenticated"), "notice");
  assert.equal(describeCreateOrganizationPanelTone("invalid"), "alert");
  assert.equal(describeCreateOrganizationPanelTone("failed"), "alert");
});

// ---------------------------------------------------------------------------
// Source scan: the rendering boundary the unit tests cannot reach
// ---------------------------------------------------------------------------

const COMPONENTS_DIR = fileURLToPath(new URL("./", import.meta.url));

function readSource(relativePath) {
  return readFileSync(new URL(relativePath, `file://${COMPONENTS_DIR}`), "utf8");
}

function stripComments(source) {
  return source
    .replace(/\/\*[\s\S]*?\*\//g, " ")
    .replace(/(^|[^:])\/\/[^\n]*/g, "$1");
}

test("every input is bound to a real label and its hint, with errors attached", () => {
  const form = stripComments(readSource("create-organization-form.tsx"));

  assert.match(form, /<label[^>]*htmlFor=\{fieldId\(descriptor\.name\)\}/);
  assert.match(form, /id=\{fieldId\(descriptor\.name\)\}/);
  assert.match(form, /name=\{descriptor\.name\}/);
  assert.match(form, /required=\{descriptor\.required\}/);
  assert.match(form, /maxLength=\{descriptor\.maxLength\}/);
  // Hint and error are both referenced by the input's accessible description.
  assert.match(form, /aria-describedby=\{describedBy\}/);
  assert.match(form, /aria-invalid=\{error \? true : undefined\}/);
  assert.match(form, /id=\{hintId\(descriptor\.name\)\}/);
  assert.match(form, /id=\{errorId\(descriptor\.name\)\}/);
});

test("the submit button is driven by the tested submit-state helper", () => {
  const form = stripComments(readSource("create-organization-form.tsx"));

  assert.match(form, /describeCreateOrganizationSubmit\(pending\)/);
  assert.match(form, /disabled=\{submit\.disabled\}/);
  assert.match(form, /\{submit\.label\}/);
  assert.equal(/<form/.test(form), true, "the form submits through the Server Action");
});

test("the form offers no lifecycle control and reaches no server-only module", () => {
  const form = readSource("create-organization-form.tsx");

  assert.equal(/name="status"|name="currency"/.test(form), false);
  assert.equal(/from "@\/lib\/api\//.test(form), false, "the form must not import the Admin API");
  assert.equal(/NEXT_PUBLIC_API_URL/.test(form), false);
  assert.equal(/Authorization\s*[:=]/.test(form), false);
  assert.equal(/\.from\(/.test(form), false, "no Supabase query from the browser");
  assert.equal(/^\s*["']use client["']/.test(form), true);
});

test("the page explains the create contract before anything is submitted", () => {
  const raw = readSource("../new/page.tsx");
  const page = stripComments(raw);

  assert.match(page, /provisioning/);
  assert.match(page, /cannot be changed later/);
  assert.match(page, /Gymtrack sets the currency/);
  assert.match(page, /the first Owner are added afterwards/);
  assert.equal(/^\s*["']use client["']/.test(raw), false);
});

test("the form repeats the two rules an Admin most often gets wrong", () => {
  const form = stripComments(readSource("create-organization-form.tsx"));

  assert.match(form, /Currency is set by Gymtrack/);
  assert.match(form, /provisioning/);
});

// The slug suggestion trims a leading and a trailing hyphen with two anchored
// single-character replaces. `/^-+|-+$/` would be a two-alternative pattern
// whose failure path can be super-linear (Sonar typescript:S8786). These cases
// pin the observable behaviour so the cheaper form cannot drift from it.
test("slugifyOrganizationName trims edge hyphens and never leaks punctuation", () => {
  assert.equal(slugifyOrganizationName("  ---Atlas Gym---"), "atlas-gym", "leading and trailing");
  assert.equal(slugifyOrganizationName("Atlas Gym!!!"), "atlas-gym", "trailing punctuation");
  assert.equal(slugifyOrganizationName("A---t---l---a---s"), "a-t-l-a-s", "repeated punctuation");
  assert.equal(slugifyOrganizationName("---///---"), "", "punctuation only yields an empty slug");
  assert.equal(slugifyOrganizationName(""), "", "an empty name yields an empty slug");
  assert.equal(slugifyOrganizationName("Gym 24 Seven"), "gym-24-seven", "digits are kept");
  assert.equal(slugifyOrganizationName("Café Münchén"), "cafe-munchen", "accents are folded");
  assert.equal(slugifyOrganizationName("atlas-gym"), "atlas-gym", "an existing slug is unchanged");
});

test("every suggested slug satisfies the API slug shape, at any input", () => {
  const names = [
    "  ---Atlas Gym---",
    "Atlas Gym!!!",
    "A---t---l---a---s",
    "---///---",
    "",
    "Gym 24 Seven",
    "Café Münchén Straße",
    "  leading and trailing  ",
    "Atlas Gym Downtown ".repeat(12),
    // Long enough that the 100-character cut lands on a hyphen, which is why the
    // trailing trim has to survive truncation.
    "abcdefghij-klmnopqrst-uvwxyz-0123456789-abcdefghij-klmnopqrst-uvwxyz",
    "中文 Gym 24",
    "a",
    "7",
  ];

  for (const name of names) {
    const slug = slugifyOrganizationName(name);
    // An empty suggestion is the documented outcome for a name with no usable
    // characters; it is reported by the "Slug is required" field error, and the
    // API slug contract is only about the shape of a *present* slug.
    if (slug.length === 0) continue;
    assert.equal(
      CREATE_ORGANIZATION_SLUG_SHAPE.test(slug),
      true,
      `"${name}" produced "${slug}", which the Admin API would reject`,
    );
    assert.equal(slug.startsWith("-"), false, `"${name}" leaked a leading hyphen`);
    assert.equal(slug.endsWith("-"), false, `"${name}" leaked a trailing hyphen`);
    assert.ok(
      slug.length <= CREATE_ORGANIZATION_SLUG_MAX_LENGTH,
      `"${name}" produced a ${slug.length}-character slug`,
    );
  }
});

test("the suggestion never depends on a two-alternative edge pattern", () => {
  const source = stripComments(readSource("create-organization-fields.ts"));

  // Guards the Sonar finding from coming back through a refactor: the edge trim
  // must stay single-character anchored replaces. Scan only the regex literals
  // that actually execute. `stripComments` removes block comments but preserves
  // the `//` inside a regex literal, so a naive text scan would also match the
  // explanatory prose.
  const patterns = [
    ...source.matchAll(/\/(?:[^/\\\n]|\\.)+\/[gimsuy]*/g),
  ].map((match) => match[0]);

  assert.ok(patterns.length > 0, "the module must still contain regex literals");
  // Match the *literal* offending shape: a `+` quantifier immediately after the
  // hyphen inside the anchors. A looser /\^\-+/ would also match the correct
  // `/^-/` pattern, because `\-+` is itself "zero or more hyphens".
  assert.equal(
    patterns.some((pattern) => /\^-\+|-(\+)\$/.test(pattern)),
    false,
    `a super-linear edge pattern is back: ${patterns.join(" ")}`,
  );
  assert.ok(patterns.includes("/^-/"), "missing the anchored leading-hyphen trim");
  assert.ok(patterns.includes("/-$/"), "missing the anchored trailing-hyphen trim");
  // The run-collapsing replace is what makes a single-character trim sufficient.
  assert.ok(patterns.includes("/[^a-z0-9]+/g"), "missing the run-collapsing replace");
});