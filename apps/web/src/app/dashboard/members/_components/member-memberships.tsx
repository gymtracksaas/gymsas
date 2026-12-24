import type { CustomerApiRequester } from "@/lib/api/customer-api";
import { membershipRelationsPageValidator } from "../../memberships/relations";
import { membershipFailureMessage } from "../../memberships/contracts";
import { MEMBERSHIP_PAGE_SIZE, pageOffset } from "../../memberships/navigation";
import { MembershipList, MembershipPagination } from "../../memberships/_components/membership-list";
import { memberDetailHref, type MemberListFilters } from "../contracts";

export async function MemberMemberships({ request, organizationId, memberId, offsetValue, listFilters, rowAction }: {
  request: CustomerApiRequester;
  organizationId: string; memberId: string; offsetValue?: string | string[];
  listFilters: MemberListFilters;
  rowAction?: Parameters<typeof MembershipList>[0]["rowAction"];
}) {
  let offset: number;
  try { offset = pageOffset(offsetValue); }
  catch { return <p role="alert">Page d’abonnements invalide. Rouvrez la fiche du membre pour recommencer.</p>; }
  const query = new URLSearchParams({ memberId, limit: String(MEMBERSHIP_PAGE_SIZE), offset: String(offset), include: "relations" });
  const result = await request({
    path: `/memberships?${query}`, organizationId,
    validateResponse: membershipRelationsPageValidator(organizationId, { memberId, limit: MEMBERSHIP_PAGE_SIZE, offset }),
  });
  if (!result.ok) return <p className="text-sm text-danger-foreground" role="alert">{membershipFailureMessage(result.failure)} Rechargez la page pour réessayer.</p>;
  return <div className="space-y-4">
    {result.data.items.length ? <MembershipList appearance="workspace" items={result.data.items} organizationId={organizationId} rowAction={rowAction} /> : <p className="text-sm text-muted-foreground">Aucun abonnement sur cette page.</p>}
    <MembershipPagination appearance="workspace" count={result.data.items.length} hasMore={result.data.hasMore} limit={MEMBERSHIP_PAGE_SIZE} offset={offset}
      href={(membershipOffset) => memberDetailHref(memberId, organizationId, listFilters, membershipOffset)} />
  </div>;
}
