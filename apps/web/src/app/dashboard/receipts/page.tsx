import Link from "next/link";
import { createCustomerApiRequester } from "@/lib/api/customer-api";
import { APP_EYEBROW } from "@/lib/ui/presentation";
import { AppScreen } from "@/components/app-screen";
import { PageHeader } from "@/components/page-header";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { formatMad } from "@/lib/format";
import { WorkspaceShell } from "../_components/workspace-shell";
import { WorkspaceScopeClear } from "../_components/dashboard-shell";
import { redirectUnauthenticated, selectedOrganization } from "../_lib/selected-organization";
import { canFindReceipts, canReadMembers } from "../_lib/page-access";
import { memberFullName, memberPageResponseValidator, validUuid } from "../members/contracts";
import { detailedReceiptText, isReceiptNumber, receiptPageValidator } from "./contracts";
import { ReceiptShare } from "./receipt-share";

export const dynamic = "force-dynamic";
const PATH = "/dashboard/receipts";

export default async function ReceiptsPage({ searchParams }: {
  searchParams: Promise<Record<string,string | string[] | undefined>>;
}) {
  const params = await searchParams, request = createCustomerApiRequester();
  const selection = await selectedOrganization(params.organization,PATH,request);
  if ("failure" in selection || typeof selection.organizationId !== "string" || !validUuid(selection.organizationId)) return <Unavailable />;
  const organizationId = selection.organizationId.toLowerCase();
  const context = await request.getContext();
  if (!context.ok) {
    if (context.reason === "unauthenticated") redirectUnauthenticated(context.code);
    return <Unavailable />;
  }
  const organization = context.context.organizations.find(item => item.id.toLowerCase() === organizationId);
  if (!organization || !canFindReceipts(organization)) return <Unavailable denied />;
  const q = typeof params.q === "string" ? params.q.trim().slice(0,100) : "";
  const number = isReceiptNumber(params.number) ? params.number : isReceiptNumber(q) ? q : undefined;
  const memberId = number === undefined && typeof params.memberId === "string" && validUuid(params.memberId) && canReadMembers(organization) ? params.memberId : undefined;
  const before = memberId && isReceiptNumber(params.before) ? params.before : undefined;
  const search = number ? { number } : memberId ? { memberId, ...(before ? { before } : {}) } : undefined;
  const href = (fields: Record<string,string>) => PATH + "?" + new URLSearchParams({ organization:organizationId,...fields });
  const [receipts,members] = await Promise.all([
    search ? request({
      path:"/receipts?" + new URLSearchParams(Object.entries(search).filter((entry): entry is [string,string] => typeof entry[1] === "string")), organizationId, authorizeOrganization:canFindReceipts,
      validateResponse:receiptPageValidator(search),
    }) : undefined,
    q && canReadMembers(organization) ? request({
      path:"/members?" + new URLSearchParams({ q,limit:"10",offset:"0",include:"search" }), organizationId,
      authorizeOrganization:canReadMembers, validateResponse:memberPageResponseValidator(organizationId,10,0),
    }) : undefined,
  ]);
  for (const answer of [receipts, members]) {
    if (answer && !answer.ok && answer.failure === "unauthenticated") redirectUnauthenticated(answer.code);
  }
  const failed = receipts && !receipts.ok;
  const showReceipts = search !== undefined || (q !== "" && (/^\d+$/.test(q) || !canReadMembers(organization)));
  if (failed && receipts.failure === "forbidden") return <Unavailable denied />;
  return <WorkspaceShell organization={organization} workspace={receipts?.ok ? receipts.workspace : members?.ok ? members.workspace : undefined}>
    <section lang="fr-MA" className="space-y-4">
      <PageHeader title="Retrouver un reçu" description="Saisissez un numéro complet de reçu ou choisissez un membre. Aucun total de caisse n’est affiché." />
      <form method="get" action={PATH} className="flex flex-col gap-2 sm:flex-row sm:items-end">
        <input type="hidden" name="organization" value={organizationId} />
        <label className="min-w-0 flex-1 text-sm">Numéro de reçu, nom ou code membre
          <Input name="q" defaultValue={q} maxLength={100} placeholder="100" />
        </label>
        <Button type="submit">Rechercher</Button>
      </form>
      {showReceipts ? <section className="min-w-0 space-y-3">
        <h2 className="font-semibold">{memberId ? "Reçus du membre" : "Reçu par numéro"}</h2>
        {failed ? <p role="alert">Reçu indisponible. Réessayez.</p> :
          !receipts?.ok || receipts.data.items.length === 0 ? <p>Aucun reçu trouvé.</p> :
          receipts.data.items.map(receipt => <article key={receipt.receiptNumber} className="min-w-0 space-y-3 rounded-lg border p-4">
            {receipt.cancelledAt ? <p className="font-bold text-danger-foreground">Annulé</p> : null}
            {memberId ? <Link prefetch={false} className="block break-words underline" href={href({number:receipt.receiptNumber})}>
              Reçu {receipt.receiptNumber} · {receipt.memberName} · {formatMad(receipt.amountMinor)}
            </Link> : <>
              <h3 className="font-semibold">Reçu d’encaissement n° {receipt.receiptNumber}</h3>
              <p className="whitespace-pre-wrap break-words text-sm">{detailedReceiptText(receipt)}</p>
              {receipt.replacementNumber ? <Link prefetch={false} className="block underline" href={href({number:receipt.replacementNumber})}>Reçu de remplacement {receipt.replacementNumber}</Link> : null}
              <ReceiptShare receipt={receipt} organizationId={organizationId} />
            </>}
          </article>)}
        {memberId && receipts?.ok && receipts.data.nextBefore ? <Link prefetch={false} className="underline" href={href({memberId,before:receipts.data.nextBefore})}>Reçus précédents</Link> : null}
      </section> : q ? null : <p>Indiquez un numéro complet ou recherchez un membre.</p>}
      {q && canReadMembers(organization) ? <section className="space-y-2">
        <h2 className="font-semibold">Membres correspondants</h2>
        {members?.ok ? members.data.items.length ? members.data.items.map(member =>
          <Link prefetch={false} key={member.id} className="block break-words rounded border p-3 underline" href={href({memberId:member.id})}>
            {memberFullName(member)} · {member.memberCode}
          </Link>) : <p>Aucun membre trouvé.</p> : <p role="alert">Recherche de membres indisponible.</p>}
      </section> : null}
    </section>
  </WorkspaceShell>;
}

function Unavailable({ denied = false }: { denied?: boolean }) {
  return <><WorkspaceScopeClear /><AppScreen lang="fr-MA" eyebrow={APP_EYEBROW}
    title={denied ? "Accès refusé" : "Reçus indisponibles"} width="wide">
    <Link prefetch={false} href="/dashboard">Retour au tableau de bord</Link>
  </AppScreen></>;
}
