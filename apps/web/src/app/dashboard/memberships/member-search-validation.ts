import type { ResponseValidator } from "@/lib/api/customer-api";
import { memberPageResponseValidator, type MemberPage } from "../members/contracts.ts";

export function memberSearchPageValidator(
  organizationId: string,
  siteId: string,
  limit: number,
  offset: number,
): ResponseValidator<MemberPage> {
  return (value) => {
    const page = memberPageResponseValidator(organizationId, limit, offset, true)(value);
    if (
      page.items.some(
        (member) => member.siteId.toLowerCase() !== siteId || member.status !== "active",
      )
    ) {
      throw new Error("Invalid member search response scope");
    }
    return page;
  };
}
