import type { MembershipChanged } from "../_lib/membership-creation.ts";
import { membershipCreationFields, validUuid, type MembershipCreationFields } from "./contracts.ts";
import type { MembershipRecordOutcome } from "./mutations.ts";

interface MembershipAttempt {
  siteId: string;
  fields: MembershipCreationFields;
}

export interface MembershipConfirmation {
  confirmedChange?: { memberId: string; change: MembershipChanged };
  unresolved?: MembershipAttempt;
}

type UnsavedOutcome = Exclude<MembershipRecordOutcome, { kind: "saved" }>;

interface UnsavedMembershipState extends MembershipConfirmation {
  message: string | null;
  code?: string;
  outcomeUnknown?: boolean;
  membershipChanged?: MembershipChanged;
}

function text(data: FormData, key: string): string {
  const item = data.get(key);
  return typeof item === "string" ? item.trim() : "";
}

export function membershipAttempt({ unresolved }: MembershipConfirmation, data: FormData): MembershipAttempt | null {
  if (unresolved) {
    const pin = text(data, "pin");
    if (pin && !/^[0-9]{4}$/.test(pin)) return null;
    return { siteId: unresolved.siteId, fields: { ...unresolved.fields, pin: unresolved.fields.payment === "cash" && pin ? pin : null } };
  }
  const siteId = text(data, "siteId");
  const fields = membershipCreationFields(data);
  return fields && validUuid(siteId) ? { siteId, fields } : null;
}

export function keptConfirmation({ confirmedChange, unresolved }: MembershipConfirmation): MembershipConfirmation {
  return { ...(confirmedChange ? { confirmedChange } : {}), ...(unresolved ? { unresolved } : {}) };
}

export function unsavedMembershipState(
  previous: MembershipConfirmation,
  attempt: MembershipAttempt,
  outcome: UnsavedOutcome,
): UnsavedMembershipState {
  if (outcome.ok) {
    const { membershipChanged } = outcome;
    return { message: null, membershipChanged, confirmedChange: { memberId: attempt.fields.memberId, change: membershipChanged } };
  }
  const stillUnknown = outcome.outcomeUnknown || (previous.unresolved !== undefined && outcome.code !== "BUSINESS_CONFLICT");
  return {
    message: outcome.message,
    ...(outcome.code ? { code: outcome.code } : {}),
    ...keptConfirmation({ confirmedChange: previous.confirmedChange }),
    ...(stillUnknown ? { outcomeUnknown: true, unresolved: { siteId: attempt.siteId, fields: { ...attempt.fields, pin: null } } } : {}),
  };
}

export function confirmedChangeFor({ confirmedChange }: MembershipConfirmation, memberId: string): MembershipChanged | null {
  return confirmedChange && confirmedChange.memberId.toLowerCase() === memberId.toLowerCase() ? confirmedChange.change : null;
}
