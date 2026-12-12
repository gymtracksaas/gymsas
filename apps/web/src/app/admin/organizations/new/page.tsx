import type { Metadata } from "next";
import Link from "next/link";

import { CreateOrganizationForm } from "../_components/create-organization-form";

/**
 * Create organization (GYM-32).
 *
 * Explains what will be created before anything is submitted: the field list is
 * fixed by the Admin API's accepted create body (name, slug, optional phone,
 * optional email, timezone), currency follows Gymtrack's own default, and the
 * new organization starts in `provisioning` because the form offers no way to
 * choose a lifecycle status.
 *
 * On success the Server Action redirects to the new organization's detail page,
 * which is where the rest of onboarding continues.
 */
/**
 * Relative title: the Admin layout's template supplies the `· Platform Admin`
 * suffix. An absolute title here would silently replace it and render this page
 * with a different product suffix from every other Admin page.
 */
export const metadata: Metadata = {
  title: "New organization",
  description: "Create a Gymtrack organization and start onboarding a gym.",
};

/** One focus treatment for the controls this page owns. */
const FOCUS =
  "focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring";

/**
 * Presentation only.
 *
 * The form card and the side panel use the same surface as the rest of Admin:
 * the fixed rules that shape a create are read next to the fields rather than
 * above them, and on a narrow screen the panel simply follows the form. Nothing
 * here decides a field, a status or a currency — the form and the Server Action
 * still own all of that.
 */
export default function NewOrganizationPage() {
  return (
    <section aria-labelledby="create-organization-heading">
      <Link
        className={`inline-flex rounded text-sm text-muted-foreground transition hover:text-foreground ${FOCUS}`}
        href="/admin/organizations"
        prefetch={false}
      >
        ← Organizations
      </Link>

      <div className="mt-4">
        <p className="text-sm font-semibold uppercase tracking-widest text-primary">
          Organization onboarding
        </p>
        <h1
          className="mt-2 text-3xl font-semibold"
          id="create-organization-heading"
        >
          Create organization
        </h1>
        <p className="mt-2 max-w-3xl text-foreground/80">
          This adds the organization itself — its name, its permanent slug and how
          to reach the gym. Sites and the first Owner are added afterwards, from
          the organization&apos;s own page.
        </p>
      </div>

      <div className="mt-6 grid max-w-5xl grid-cols-1 gap-6 xl:grid-cols-[minmax(0,1fr)_minmax(300px,0.7fr)] xl:items-start">
        <div className="rounded-2xl border border-border bg-card p-6">
          <CreateOrganizationForm />
        </div>

        <aside
          aria-labelledby="create-organization-notes-heading"
          className="rounded-2xl border border-border bg-background/60 p-6"
        >
          <h2
            className="text-sm font-semibold uppercase tracking-widest text-muted-foreground"
            id="create-organization-notes-heading"
          >
            Before you submit
          </h2>
          <ul className="mt-3 list-inside list-disc space-y-2 text-sm leading-relaxed text-muted-foreground">
            <li>
              The slug becomes the organization&apos;s permanent identifier and
              cannot be changed later.
            </li>
            <li>Gymtrack sets the currency; it is not chosen here.</li>
            <li>
              A new organization starts in{" "}
              <span className="text-foreground">provisioning</span> and becomes
              active once it has at least one site and exactly one active Owner.
            </li>
          </ul>
        </aside>
      </div>
    </section>
  );
}
