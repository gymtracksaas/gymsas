import { redirect } from "next/navigation";
import { getMeContext } from "@/lib/api/me-context";
import type { CustomerFailure } from "@/lib/api/customer-api";

export async function selectedOrganization(value: string | string[] | undefined, path: string): Promise<{ organizationId: string | string[] } | { failure: CustomerFailure }> {
  if (value !== undefined) return { organizationId: value };
  const context = await getMeContext();
  if (!context.ok) {
    if (context.reason === "unauthenticated") redirect("/login");
    if (context.reason === "forbidden") redirect("/no-access");
    return { failure: "unavailable" };
  }
  if (context.context.organizations.length === 0) redirect("/no-access");
  if (context.context.organizations.length > 1) redirect("/select-organization");
  const id = context.context.organizations[0].id;
  redirect(`${path}?organization=${encodeURIComponent(id)}`);
}
