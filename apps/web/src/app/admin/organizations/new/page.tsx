import type { Metadata } from "next";
import Link from "next/link";

import { CreateOrganizationForm } from "@/app/admin/admin-forms";

export const metadata: Metadata = {
  title: "New organization · Admin",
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
        Add the organization&apos;s details. It starts in provisioning and stays
        there until it has at least one site and exactly one active Owner.
      </p>
      <div className="mt-6 rounded-2xl border border-slate-800 bg-slate-900 p-6">
        <CreateOrganizationForm />
      </div>
    </section>
  );
}
