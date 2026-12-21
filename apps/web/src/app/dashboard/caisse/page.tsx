import { redirect } from "next/navigation";

export default async function CaisseRedirect({ searchParams }: { searchParams: Promise<{ organization?: string | string[] }> }) {
  const { organization } = await searchParams;
  redirect(typeof organization === "string"
    ? `/dashboard/payments?organization=${encodeURIComponent(organization)}`
    : "/dashboard/payments");
}
