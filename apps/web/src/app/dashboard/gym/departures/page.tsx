import Link from "next/link";
import { createCustomerApiRequester } from "@/lib/api/customer-api";
import { selectedOwnerRead } from "../../_lib/selected-organization";
import { WorkspaceShell } from "../../_components/workspace-shell";
import { PageHeader } from "@/components/page-header";
import { AppScreen } from "@/components/app-screen";
import { reasonLabels,type Reason } from "../../_components/member-answer/contracts";
function parse(value:unknown){
 if(!value||typeof value!=="object")throw new Error("Invalid departures");
 const {items,automatic}=value as Record<string,unknown>;
 if(!Array.isArray(items)||typeof automatic!=="number"||!Number.isSafeInteger(automatic)||automatic<0)throw new Error("Invalid totals");
 return {automatic,items:items.map(row=>{if(!row||typeof row.reason!=="string"||!["unspecified",...Object.keys(reasonLabels)].includes(row.reason)||!Number.isSafeInteger(row.count)||row.count<0)throw new Error("Invalid total");return {reason:row.reason as Reason|"unspecified",count:row.count as number};})};
}
export const dynamic="force-dynamic";
export default async function DeparturesPage({searchParams}:{searchParams:Promise<{organization?:string|string[];month?:string}>}){
 const params=await searchParams;
 const month=params.month??new Intl.DateTimeFormat("en-CA",{year:"numeric",month:"2-digit",timeZone:"Africa/Casablanca"}).format(new Date());
 const request=createCustomerApiRequester();
 if(!/^\d{4}-(0[1-9]|1[0-2])$/.test(month))return <AppScreen title="Mois invalide" eyebrow="GymTrack" width="wide"><Link href="/dashboard/gym" className="underline">Retour à ma salle</Link></AppScreen>;
 const selected=await selectedOwnerRead(params.organization,"/dashboard/gym/departures",request,org=>request({path:`/member-answers/totals?month=${month}`,organizationId:org,validateResponse:parse,authorizeOrganization:o=>o.role==="owner"}));
 if("failure" in selected)return <AppScreen title="Départs indisponibles" eyebrow="GymTrack" width="wide"><Link href="/dashboard" className="underline">Retour au tableau de bord</Link></AppScreen>;
 const {result,organization,organizationId}=selected;
 return <WorkspaceShell organization={organization} workspace={result.workspace}><section lang="fr-MA" className="grid max-w-2xl gap-4"><PageHeader headingId="departures" title="Départs des membres" description="Les départs confirmés sont comptés une seule fois, dans le mois de l’archivage."/><form className="flex flex-wrap items-end gap-2"><input type="hidden" name="organization" value={organizationId}/><label className="grid gap-1 text-sm">Mois<input type="month" name="month" defaultValue={month} required className="rounded-md border border-border bg-background p-2"/></label><button type="submit" className="rounded-md border border-border p-2 text-sm">Afficher</button></form><div className="rounded-lg border border-border p-4"><h2 className="font-semibold">Départs confirmés : {result.data.items.reduce((n,row)=>n+row.count,0)}</h2>{result.data.items.length?<ul className="mt-3 grid gap-2">{result.data.items.map(row=><li key={row.reason} className="flex justify-between gap-2">{row.reason==="unspecified"?"Non précisé":reasonLabels[row.reason]} <strong>{row.count}</strong></li>)}</ul>:<p className="mt-2 text-muted-foreground">Aucun départ confirmé ce mois.</p>}</div><p className="rounded-lg border border-border p-4">Archivages automatiques : {result.data.automatic}</p></section></WorkspaceShell>;
}
