import { normalizePhone } from "../../../lib/phone.ts";
import { workspaceHref } from "../memberships/navigation.ts";

const NAME_LENGTH = 100;
const PHONE_LENGTH = 30;
const PHONE_CHARACTERS = /^[+\d\s().-]+$/;
const PHONE_MIN_DIGITS = 6;

export interface MemberPrefill {
  firstName: string;
  lastName: string;
  phone: string;
}

export type MemberPrefillParams = { [Key in keyof MemberPrefill]?: string | string[] };

export const EMPTY_MEMBER_PREFILL: MemberPrefill = { firstName: "", lastName: "", phone: "" };

function looksLikePhone(term: string): boolean {
  return normalizePhone(term) !== null ||
    (PHONE_CHARACTERS.test(term) && term.replace(/\D/g, "").length >= PHONE_MIN_DIGITS);
}

export function prefillFromSearch(query: string): MemberPrefill {
  const term = query.trim();
  if (looksLikePhone(term)) return { ...EMPTY_MEMBER_PREFILL, phone: term.slice(0, PHONE_LENGTH) };
  if (!/\p{L}/u.test(term)) return EMPTY_MEMBER_PREFILL;
  const [firstName = "", ...rest] = term.split(/\s+/);
  return { firstName: firstName.slice(0, NAME_LENGTH), lastName: rest.join(" ").slice(0, NAME_LENGTH), phone: "" };
}

export function prefillFromParams(params: MemberPrefillParams): MemberPrefill {
  const read = (value: string | string[] | undefined, length: number) =>
    typeof value === "string" ? value.trim().slice(0, length) : "";
  return {
    firstName: read(params.firstName, NAME_LENGTH),
    lastName: read(params.lastName, NAME_LENGTH),
    phone: read(params.phone, PHONE_LENGTH),
  };
}

export function newMemberHref(form: "register" | "new", organizationId: string, query: string): string {
  return workspaceHref(`/dashboard/members/${form}`, organizationId, { ...prefillFromSearch(query) });
}
