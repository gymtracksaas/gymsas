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
import { canUseCashSessions } from "../_lib/page-access";
import { validUuid } from "../members/contracts";
import { parsePaymentCorrection } from "../payments/correction-contract";
import { parseSessionDetails } from "./contracts";
import { CashSessionPanel } from "./panel";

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
  const paymentId=organization.role==="owner"&&typeof params.payment==="string"&&validUuid(params.payment)?params.payment:undefined;
  if(!site)return <WorkspaceShell organization={organization}><PageHeader title="Ma caisse"/><p role="status">Aucun site accessible.</p></WorkspaceShell>;
  const [detail,payment]=await Promise.all([
    request({path:`/cash-sessions/sites/${site.id}`,organizationId:org,workspace:false,authorizeOrganization:canUseCashSessions,validateResponse:parseSessionDetails}),
    paymentId?request({path:`/payments/${paymentId}/correction`,organizationId:org,authorizeOrganization:o=>o.role==="owner",validateResponse:value=>parsePaymentCorrection(value,paymentId)}):undefined,
  ]);
  if(!detail.ok&&detail.failure==="unauthenticated")redirectUnauthenticated(detail.code);
  if(!detail.ok&&detail.failure==="forbidden")return <Unavailable denied/>;
  const due=payment?.ok&&payment.data.payment.reversal?payment.data.payment.cashReturn?.dueMinor:null;
  return <WorkspaceShell organization={organization} workspace={detail.ok?detail.workspace:undefined}>
    <section lang="fr-MA" className="min-w-0 space-y-4">
      <PageHeader title="Ma caisse" description="Comptez votre argent avant de voir le montant attendu."/>
      <form method="get" action={PATH} className="flex flex-col gap-2 sm:flex-row sm:items-end">
        <input type="hidden" name="organization" value={org}/>
        {paymentId?<input type="hidden" name="payment" value={paymentId}/>:null}
        <label className="min-w-0 flex-1 text-sm">Site
          <NativeSelect name="site" defaultValue={site.id} className="w-full">{organization.sites.map(row=><option key={row.id} value={row.id}>{row.name}</option>)}</NativeSelect>
        </label>
        <Button type="submit">Afficher</Button>
      </form>
      {detail.ok?<CashSessionPanel key={site.id} organizationId={org} siteId={site.id} initial={detail.data}
        owner={organization.role==="owner"} pinRequired={organization.cashPinRequired}
        authorizationPayment={paymentId&&due&&due!=="0"?{id:paymentId,amountMinor:due}:null}/>:<p role="alert">La caisse est indisponible. Rechargez la page.</p>}
    </section>
  </WorkspaceShell>;
}
function Unavailable({denied=false}:{denied?:boolean}){
  return <><WorkspaceScopeClear/><AppScreen lang="fr-MA" width="wide" eyebrow={APP_EYEBROW} title={denied?"Accès refusé":"Caisse indisponible"}><Link href="/dashboard" prefetch={false}>Retour au tableau de bord</Link></AppScreen></>;
}
