import type { ReactNode } from "react";
import type { PaginationNavigation } from "@/components/pagination";
import { membershipFailureMessage } from "../../memberships/contracts";
import { MEMBERSHIP_PAGE_SIZE } from "../../memberships/navigation";
import type { MembershipWithRelations } from "../../memberships/relations";
import { MembershipList, MembershipPagination } from "../../memberships/_components/membership-list";
import type { MemberMembershipsRead, MemberPeriodsRead } from "../member-profile-reads";
import { membershipReminder, type ReminderChoice } from "../member-reminders";

export async function MemberMemberships({ organizationId, membershipsRead, periodsRead, offset, href, navigation, rowAction }: {
  organizationId: string;
  membershipsRead: MemberMembershipsRead | null;
  periodsRead: MemberPeriodsRead | null;
  offset: number;
  href: (offset: number) => string;
  navigation: PaginationNavigation;
  rowAction: (membership: MembershipWithRelations, reminder: ReminderChoice | null) => ReactNode;
}) {
  if (!membershipsRead) return <p role="alert">Page d’abonnements invalide. Rouvrez la fiche du membre pour recommencer.</p>;
  const [result, periods] = await Promise.all([membershipsRead, periodsRead]);
  if (!result.ok) return <p className="text-sm text-danger-foreground" role="alert">{membershipFailureMessage(result.failure)} Rechargez la page pour réessayer.</p>;
  const { items, hasMore } = result.data;
  const reminder = offset === 0 ? membershipReminder(items, periods?.ok ? periods.data.items : []) : null;
  return <div className="space-y-4">
    {items.length ? <MembershipList items={items} organizationId={organizationId} rowAction={(membership) =>
      rowAction(membership, reminder?.membershipId === membership.id ? reminder : null)} showMember={false} /> : <p className="text-sm text-muted-foreground">Aucun abonnement sur cette page.</p>}
    <MembershipPagination count={items.length} hasMore={hasMore} limit={MEMBERSHIP_PAGE_SIZE} offset={offset} href={href} navigation={navigation} />
  </div>;
}
