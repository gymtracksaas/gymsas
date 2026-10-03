import { redirect } from "next/navigation";

/** Canonical Admin Lite entry point; the only screen is organization onboarding. */
export default function AdminHomePage() {
  redirect("/admin/organizations");
}
