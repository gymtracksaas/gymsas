"use client";

import { MessageCircle } from "lucide-react";
import type { ReminderKind } from "../_components/member-message/last-reminder";
import { MessageButton } from "../_components/member-message/message-button";
import type { Deadline } from "./contracts";
import { reminderFacts } from "./reminder";

type ReminderRow = Pick<Deadline, "membershipId" | "memberId" | "siteId" | "periodId" | "name" | "firstName" | "memberCode" | "phone" | "date" | "amountMinor">;

export function ReminderButtons({ row, kind, compact = false }: { row: ReminderRow; kind: ReminderKind; compact?: boolean }) {
  return (
    <MessageButton
      className="h-9 px-3 text-sm max-sm:h-11"
      subject={{
        membershipId: row.membershipId,
        memberId: row.memberId,
        siteId: row.siteId,
        name: row.name,
        firstName: row.firstName,
        memberCode: row.memberCode,
        phone: row.phone,
        facts: reminderFacts(row, kind),
      }}
      title="Rappel WhatsApp"
      variant="outline"
    >
      {compact ? <MessageCircle aria-hidden="true" className="size-4 max-sm:hidden xl:hidden" /> : null}
      <span className={compact ? "sm:max-xl:sr-only" : undefined}>Rappel WhatsApp</span>
    </MessageButton>
  );
}
