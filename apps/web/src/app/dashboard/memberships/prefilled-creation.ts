import type { CustomerApiRequester, CustomerApiResult, CustomerFailure } from "@/lib/api/customer-api";
import type { MeContextOrganization, SelectedWorkspace } from "@/lib/api/me-context";
import { memberResponseValidator, type Member } from "../members/contracts.ts";
import { canCreateMembership, canCreateMembershipAtSite, validatePlanPage, type Plan } from "./contracts.ts";

type CreationResult = { ok: true; member: Member; plans: Plan[]; hasMore: boolean; organization: MeContextOrganization; workspace?: SelectedWorkspace } |
  { ok: false; failure: CustomerFailure };

function creationAccess(result: CustomerApiResult<Member>, expectedSiteId: string): CustomerFailure | null {
  if (!result.ok) return result.failure;
  if (expectedSiteId && result.data.siteId.toLowerCase() !== expectedSiteId) return "validation";
  if (result.organization.status !== "active") return "organization-inactive";
  if (!canCreateMembershipAtSite(result.organization, result.data.siteId)) return "forbidden";
  if (result.data.status !== "active") return "conflict";
  return null;
}

export async function loadPrefilledCreation(
  request: CustomerApiRequester,
  input: { organizationId: string; memberId: string; siteId: string; planQ: string },
): Promise<CreationResult> {
  const query = new URLSearchParams({ limit: "100", offset: "0", isActive: "true", memberId: input.memberId });
  if (input.planQ) query.set("q", input.planQ);
  const memberRead = request({
    path: `/members/${input.memberId}?include=membership-summary`, organizationId: input.organizationId,
    validateResponse: memberResponseValidator(input.organizationId, input.memberId, { requireMembershipSummary: true }),
  });
  const planRead = request({
    path: `/membership-plans?${query}`, organizationId: input.organizationId,
    validateResponse: (value) => validatePlanPage(value, { limit: 100, offset: 0 }),
    authorizeOrganization: canCreateMembership,
  }).catch(() => ({ ok: false as const, failure: "unavailable" as const }));
  const member = await memberRead;
  const failure = creationAccess(member, input.siteId);
  if (failure) return { ok: false, failure };
  if (!member.ok) return member;
  const plans = await planRead;
  if (!plans.ok) return plans;
  if (plans.data.items.some((plan) => plan.organizationId.toLowerCase() !== input.organizationId.toLowerCase() || !plan.isActive)) {
    return { ok: false, failure: "contract-error" };
  }
  return { ok: true, member: member.data, organization: member.organization, workspace: member.workspace, plans: plans.data.items, hasMore: plans.data.hasMore };
}
