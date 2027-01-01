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
import { monday, validMonday, weekResponse, scheduleRequestsResponse, scheduleHistoryResponse } from "./contracts";
import { ScheduleHistory } from "./schedule-history";
import { ScheduleRequestsPanel } from "./schedule-requests";
import { ScheduleWorkspace } from "./schedule-workspace";
export const dynamic = "force-dynamic";
export default async function SchedulePage({
  searchParams,
}: {
  searchParams: Promise<{
    organization?: string | string[];
    site?: string;
    week?: string;
    view?: string;
    series?:string;person?:string;from?:string;until?:string;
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
  if ("failure" in context) return <Unavailable/>;
  if(params.view==="requests"){
    if(context.organization.status!=="active")return <Unavailable/>;
    const result=await request({organizationId:selection.organizationId,path:"/staff-schedule/requests",validateResponse:scheduleRequestsResponse,authorizeOrganization:o=>o.status==="active"});
    if(!result.ok){if(result.failure==="unauthenticated")redirect("/login");return <Unavailable/>;}
    return <WorkspaceShell organization={result.organization} workspace={result.workspace}>
      <section lang="fr-MA" className="grid gap-4">
        <PageHeader title="Demandes de planning" description="Remplacements et échanges proposés, acceptés ou refusés."/>
        {canOpenWorkspacePage(result.organization,"schedule")?<Link className="underline" href={`/dashboard/schedule?organization=${result.organizationId}`}>Retour au planning</Link>:null}
        <ScheduleRequestsPanel organizationId={result.organizationId} items={result.data.items}/>
      </section>
    </WorkspaceShell>;
  }
  if(!canOpenWorkspacePage(context.organization,"schedule"))return <Unavailable/>;
  if(params.view==="history"){
    const query=new URLSearchParams();
    for(const [key,value] of [["siteId",params.site],["personId",params.person],["seriesId",params.series],["from",params.from],["until",params.until]] as const){
      if(typeof value==="string"&&value)query.set(key,value);
    }
    const result=await request({organizationId:selection.organizationId,path:`/staff-schedule/history?${query}`,validateResponse:scheduleHistoryResponse,authorizeOrganization:o=>canOpenWorkspacePage(o,"schedule")});
    if(!result.ok){if(result.failure==="unauthenticated")redirect("/login");return <Unavailable/>;}
    return <WorkspaceShell organization={result.organization} workspace={result.workspace}><ScheduleHistory organizationId={result.organizationId} sites={result.organization.sites} owner={result.organization.role==="owner"} params={params} {...result.data}/></WorkspaceShell>;
  }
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
        <Link className="underline" prefetch={false} href={`/dashboard/schedule?organization=${result.organizationId}&view=requests`}>Demandes de planning</Link>
        <Link className="underline" prefetch={false} href={`/dashboard/schedule?organization=${result.organizationId}&view=history`}>Historique des horaires</Link>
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
