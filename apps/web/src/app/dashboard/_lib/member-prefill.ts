import { normalizePhone } from "../../../lib/phone.ts";
import { workspaceHref } from "./workspace-href.ts";

const NAME_LENGTH = 200;
const LEGACY_NAME_LENGTH = 100;
const PHONE_LENGTH = 30;
const PHONE_CHARACTERS = /^[+\d\s().-]+$/;
const PHONE_MIN_DIGITS = 6;

export interface MemberPrefill {
  fullName: string;
  phone: string;
}

export type MemberPrefillParams = {
  fullName?: string | string[];
  firstName?: string | string[];
  lastName?: string | string[];
  phone?: string | string[];
};

export const EMPTY_MEMBER_PREFILL: MemberPrefill = { fullName: "", phone: "" };

function looksLikePhone(term: string): boolean {
  return normalizePhone(term) !== null ||
    (PHONE_CHARACTERS.test(term) && term.replace(/\D/g, "").length >= PHONE_MIN_DIGITS);
}

export function prefillFromSearch(query: string): MemberPrefill {
  const term = query.trim();
  if (looksLikePhone(term)) return { ...EMPTY_MEMBER_PREFILL, phone: term.slice(0, PHONE_LENGTH) };
  if (!/\p{L}/u.test(term)) return EMPTY_MEMBER_PREFILL;
  return { fullName: term.slice(0, NAME_LENGTH), phone: "" };
}

export function prefillFromParams(params: MemberPrefillParams): MemberPrefill {
  const read = (value: string | string[] | undefined, length: number) =>
    typeof value === "string" ? value.trim().slice(0, length) : "";
  const direct = read(params.fullName, NAME_LENGTH);
  const legacy = [read(params.firstName, LEGACY_NAME_LENGTH), read(params.lastName, LEGACY_NAME_LENGTH)]
    .filter(Boolean)
    .join(" ")
    .slice(0, NAME_LENGTH);
  return {
    fullName: direct || legacy,
    phone: read(params.phone, PHONE_LENGTH),
  };
}

export function newMemberHref(form: "register" | "new", organizationId: string, query: string): string {
  return workspaceHref(`/dashboard/members/${form}`, organizationId, { ...prefillFromSearch(query) });
}
