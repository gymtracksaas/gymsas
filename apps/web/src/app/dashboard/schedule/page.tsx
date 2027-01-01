import Link from "next/link";
import { redirect } from "next/navigation";
import { createCustomerApiRequester } from "@/lib/api/customer-api";
import {
  selectedOrganization,
  resolveSelectedOrganization,
} from "../_lib/selected-organization";
import { canOpenWorkspacePage } from "../_lib/page-access";
import { WorkspaceShell } from "../_components/workspace-shell";
import { PageHeader } from "@/components/page-header";
import { AppScreen } from "@/components/app-screen";
import { monday, validMonday, weekResponse } from "./contracts";
import { ScheduleWorkspace } from "./schedule-workspace";
export const dynamic = "force-dynamic";
export default async function SchedulePage({
  searchParams,
}: {
  searchParams: Promise<{
    organization?: string | string[];
    site?: string;
    week?: string;
  }>;
}) {
  const params = await searchParams,
    request = createCustomerApiRequester();
  const selection = await selectedOrganization(
    params.organization,
    "/dashboard/schedule",
    request,
  );
  if ("failure" in selection || typeof selection.organizationId !== "string")
    return <Unavailable />;
  const context = await resolveSelectedOrganization(
    selection.organizationId,
    request,
  );
  if (
    "failure" in context ||
    !canOpenWorkspacePage(context.organization, "schedule")
  )
    return <Unavailable />;
  const site =
    context.organization.sites.find((s) => s.id === params.site) ??
    (params.site ? undefined : context.organization.sites[0]);
  if (!site) return <Unavailable />;
  const today = new Intl.DateTimeFormat("en-CA", {
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    timeZone: site.timezone ?? "Africa/Casablanca",
  }).format(new Date());
  const week = params.week === undefined ? monday(today) : params.week;
  if (!validMonday(week)) return <Unavailable />;
  const result = await request({
    path: `/staff-schedule?siteId=${site.id}&week=${week}`,
    organizationId: selection.organizationId,
    validateResponse: weekResponse,
    authorizeOrganization: (o) => canOpenWorkspacePage(o, "schedule"),
  });
  if (!result.ok) {
    if (result.failure === "unauthenticated") redirect("/login");
    return <Unavailable />;
  }
  return (
    <WorkspaceShell
      organization={result.organization}
      workspace={result.workspace}
    >
      <section lang="fr-MA" className="grid gap-5">
        <PageHeader
          headingId="schedule-heading"
          title="Planning"
          description="Organisez les horaires de votre équipe, semaine par semaine."
        />
        <ScheduleWorkspace
          key={`${site.id}:${week}`}
          organizationId={result.organizationId}
          siteId={site.id}
          week={week}
          sites={result.organization.sites}
          initial={result.data}
        />
      </section>
    </WorkspaceShell>
  );
}
function Unavailable() {
  return (
    <AppScreen
      lang="fr-MA"
      eyebrow="GymTrack"
      title="Planning indisponible"
      lead="Vérifiez votre accès au site ou réessayez."
      width="wide"
    >
      <Link href="/dashboard" className="underline">
        Retour au tableau de bord
      </Link>
    </AppScreen>
  );
}
