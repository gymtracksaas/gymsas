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

export default function NewOrganizationPage() {
  return (
    <section className="mx-auto max-w-2xl">
      <Link className="text-sm text-slate-400 hover:text-white" href="/admin/organizations">
        ← Organizations
      </Link>
      <h1 className="mt-4 text-3xl font-semibold">Create organization</h1>
      <p className="mt-2 text-slate-300">
        This adds the organization itself — its name, its permanent slug and how
        to reach the gym. Sites and the first Owner are added afterwards, from
        the organization&apos;s own page.
      </p>
      <ul className="mt-4 list-inside list-disc space-y-1 text-sm text-slate-400">
        <li>The slug becomes the organization&apos;s permanent identifier and cannot be changed later.</li>
        <li>Gymtrack sets the currency; it is not chosen here.</li>
        <li>
          A new organization starts in <span className="text-slate-200">provisioning</span> and
          becomes active once it has at least one site and exactly one active Owner.
        </li>
      </ul>
      <div className="mt-6 rounded-2xl border border-slate-800 bg-slate-900 p-6">
        <CreateOrganizationForm />
      </div>
    </section>
  );
}