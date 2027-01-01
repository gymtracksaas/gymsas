import Link from "next/link";
import { createCustomerApiRequester } from "@/lib/api/customer-api";
import { PageHeader } from "@/components/page-header";
import { Button } from "@/components/ui/button";
import { NativeSelect } from "@/components/ui/select";
import { AppScreen } from "@/components/app-screen";
import { APP_EYEBROW } from "@/lib/ui/presentation";
import { WorkspaceShell } from "../_components/workspace-shell";
import { WorkspaceScopeClear } from "../_components/dashboard-shell";
import { redirectUnauthenticated, selectedOrganization } from "../_lib/selected-organization";
import { canUseCashSessions, canCollectCashSessions } from "../_lib/page-access";
import { validUuid } from "../members/contracts";
import { parsePaymentCorrection } from "../payments/correction-contract";
import { parseSessionDetails, parseCashHandovers } from "./contracts";
import { CashSessionPanel } from "./panel";
import { LateCashPanel } from "./late-cash-panel";
import { HandoverPanel } from "./handover-panel";

export const dynamic="force-dynamic";
const PATH="/dashboard/cash-sessions";
export default async function CashSessionsPage({searchParams}:{searchParams:Promise<Record<string,string|string[]|undefined>>}){
  const params=await searchParams,request=createCustomerApiRequester();
  const selection=await selectedOrganization(params.organization,PATH,request);
  if("failure" in selection||typeof selection.organizationId!=="string"||!validUuid(selection.organizationId))return <Unavailable/>;
  const org=selection.organizationId.toLowerCase();
  const context=await request.getContext();
  if(!context.ok){if(context.reason==="unauthenticated")redirectUnauthenticated(context.code);return <Unavailable/>;}
  const organization=context.context.organizations.find(row=>row.id.toLowerCase()===org);
  if(!organization||!canUseCashSessions(organization))return <Unavailable denied/>;
  const site=typeof params.site==="string"?organization.sites.find(row=>row.id===params.site):organization.sites[0];
  const history=params.view==="handover"||!canCollectCashSessions(organization);
  const status=typeof params.status==="string"&&["all","awaiting","confirmed","reopened"].includes(params.status)?params.status:"all";
  const before=typeof params.before==="string"&&validUuid(params.before)?params.before:undefined;
  const paymentId=organization.role==="owner"&&typeof params.payment==="string"&&validUuid(params.payment)?params.payment:undefined;
  if(!site)return <WorkspaceShell organization={organization}><PageHeader title="Ma caisse"/><p role="status">Aucun site accessible.</p></WorkspaceShell>;
  const viewHref=(view:string,extra:Record<string,string>={})=>PATH+"?"+new URLSearchParams({organization:org,site:site.id,view,...extra});
  if(history){
    const query=new URLSearchParams({status,...(before?{before}:{})});
    const handovers=await request({path:`/cash-sessions/sites/${site.id}/handovers?`+query,organizationId:org,workspace:false,authorizeOrganization:canUseCashSessions,validateResponse:parseCashHandovers});
    if(!handovers.ok&&handovers.failure==="unauthenticated")redirectUnauthenticated(handovers.code);
    if(!handovers.ok&&handovers.failure==="forbidden")return <Unavailable denied/>;
    return <WorkspaceShell organization={organization} workspace={handovers.ok?handovers.workspace:undefined}>
      <section lang="fr-MA" className="min-w-0 space-y-4">
        <PageHeader title="Remises de caisse" description="Historique des comptages et des confirmations."/>
        {canCollectCashSessions(organization)?<Link className="underline" prefetch={false} href={viewHref("current")}>Ma caisse</Link>:null}
        <form method="get" action={PATH} className="flex flex-col gap-2 sm:flex-row sm:items-end">
          <input type="hidden" name="organization" value={org}/><input type="hidden" name="view" value="handover"/>
          <label className="min-w-0 flex-1 text-sm">Site<NativeSelect name="site" defaultValue={site.id} className="w-full">{organization.sites.map(row=><option key={row.id} value={row.id}>{row.name}</option>)}</NativeSelect></label>
          <label className="min-w-0 flex-1 text-sm">État<NativeSelect name="status" defaultValue={status} className="w-full"><option value="all">Tous</option><option value="awaiting">À confirmer</option><option value="confirmed">Argent reçu</option><option value="reopened">Rouverts</option></NativeSelect></label>
          <Button type="submit">Afficher</Button>
        </form>
        {handovers.ok?<><HandoverPanel organizationId={org} siteId={site.id} rows={handovers.data.items} owner={organization.role==="owner"} canCollect={canCollectCashSessions(organization)}/>
          {handovers.data.nextBefore?<Link className="underline" prefetch={false} href={viewHref("handover",{status,before:handovers.data.nextBefore})}>Remises précédentes</Link>:null}
          {before?<Link className="underline" prefetch={false} href={viewHref("handover",{status})}>Retour aux plus récentes</Link>:null}</>:<p role="alert">Historique indisponible. Rechargez la page.</p>}
      </section>
    </WorkspaceShell>;
  }
  const [detail,payment]=await Promise.all([
    request({path:`/cash-sessions/sites/${site.id}`,organizationId:org,workspace:false,authorizeOrganization:canCollectCashSessions,validateResponse:parseSessionDetails}),
    paymentId?request({path:`/payments/${paymentId}/correction`,organizationId:org,authorizeOrganization:o=>o.role==="owner",validateResponse:value=>parsePaymentCorrection(value,paymentId)}):undefined,
  ]);
  if(!detail.ok&&detail.failure==="unauthenticated")redirectUnauthenticated(detail.code);
  if(!detail.ok&&detail.failure==="forbidden")return <Unavailable denied/>;
  const due=payment?.ok&&payment.data.payment.reversal?payment.data.payment.cashReturn?.dueMinor:null;
  return <WorkspaceShell organization={organization} workspace={detail.ok?detail.workspace:undefined}>
    <section lang="fr-MA" className="min-w-0 space-y-4">
      <PageHeader title="Ma caisse" description="Comptez votre argent avant de voir le montant attendu."/>
      <Link className="underline" prefetch={false} href={viewHref("handover")}>Historique des remises</Link>
      <form method="get" action={PATH} className="flex flex-col gap-2 sm:flex-row sm:items-end">
        <input type="hidden" name="organization" value={org}/>
        {paymentId?<input type="hidden" name="payment" value={paymentId}/>:null}
        <label className="min-w-0 flex-1 text-sm">Site
          <NativeSelect name="site" defaultValue={site.id} className="w-full">{organization.sites.map(row=><option key={row.id} value={row.id}>{row.name}</option>)}</NativeSelect>
        </label>
        <Button type="submit">Afficher</Button>
      </form>
      {detail.ok&&detail.data.lateOverview?<LateCashPanel overview={detail.data.lateOverview} organizationId={org} siteId={site.id} owner={organization.role==="owner"} timezone={site.timezone}/>:null}
      {detail.ok?<CashSessionPanel key={site.id} organizationId={org} siteId={site.id} initial={detail.data}
        owner={organization.role==="owner"} pinRequired={organization.cashPinRequired}
        authorizationPayment={paymentId&&due&&due!=="0"?{id:paymentId,amountMinor:due}:null}/>:<p role="alert">La caisse est indisponible. Rechargez la page.</p>}
    </section>
  </WorkspaceShell>;
}
function Unavailable({denied=false}:{denied?:boolean}){
  return <><WorkspaceScopeClear/><AppScreen lang="fr-MA" width="wide" eyebrow={APP_EYEBROW} title={denied?"Accès refusé":"Caisse indisponible"}><Link href="/dashboard" prefetch={false}>Retour au tableau de bord</Link></AppScreen></>;
}
