const MEMBER_CODE = /^[1-9][0-9]{2,}$/;

export function parseMemberCode(value: unknown): string | null {
  if (value === undefined || value === null) return null;
  if (typeof value !== "string" || !MEMBER_CODE.test(value)) throw new Error("Invalid member code");
  return value;
}

export function memberReference<MemberNumber extends string | null>(
  member: { memberCode: string | null; memberNumber: MemberNumber },
): string | MemberNumber {
  return member.memberCode ?? member.memberNumber;
}
