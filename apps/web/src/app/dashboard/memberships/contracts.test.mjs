import { validCalendarDate } from "../../../lib/api/timestamp.ts";
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { canChangeMembershipPlan, canCreateMembership, canCreateMembershipAtSite, canDisplayMembershipSite, canFilterMembershipsByMember, canReadMemberships, canUpdateMembership, canUpdateMembershipAtSite, MEMBERSHIP_MEMBER_FILTER_UNAVAILABLE, membershipCreationFields, membershipFailureMessage, membershipForbiddenMessage, membershipMutationMatches, membershipPlanOptions, membershipRelationsVerdict, membershipUpdateBody, membershipWriteRefusalMessage, validateMembership, validateMembershipPage, validatePlan } from "./contracts.ts";
import { membershipFilters } from "./navigation.ts";
import { workspaceHref } from "../_lib/workspace-href.ts";
import { canFilterBySite } from "../members/contracts.ts";

const form = readFileSync(new URL("./_components/membership-form.tsx", import.meta.url), "utf8");

const ORG = "00000000-0000-4000-8000-000000000001";
const membership = {
  id: "00000000-0000-4000-8000-000000000002", organizationId: ORG,
  siteId: "00000000-0000-4000-8000-000000000003", memberId: "00000000-0000-4000-8000-000000000004",
  planId: "00000000-0000-4000-8000-000000000005", startDate: "2026-10-31", endDate: "2027-01-31",
  status: "active", createdAt: "2026-10-12T12:00:00.000Z", updatedAt: "2026-10-12T12:00:00.000Z",
};

test("membership validator preserves date-only values and strips uncontracted fields", () => {
  assert.deepEqual(validateMembership({ ...membership, internal: "ignored" }), membership);
  assert.deepEqual(validateMembershipPage({ items: [membership], limit: 25, offset: 50, hasMore: true }, { limit: 25, offset: 50 }), {
    items: [membership], limit: 25, offset: 50, hasMore: true,
  });
});

test("membership validators reject mismatched pagination, oversized pages, bad states, and invalid dates", () => {
  assert.throws(() => validateMembershipPage({ items: [], limit: 25, offset: 0, hasMore: false }, { limit: 25, offset: 25 }));
  assert.throws(() => validateMembershipPage({ items: Array(2).fill(membership), limit: 1, offset: 0, hasMore: true }, { limit: 1, offset: 0 }));
  for (const invalid of [
    { ...membership, status: "pending" }, { ...membership, startDate: "2026-02-29" },
    { ...membership, endDate: "2026-01-01" }, { ...membership, siteId: "foreign" },
  ]) assert.throws(() => validateMembership(invalid));
  assert.equal(validCalendarDate("2024-02-29"), true);
  assert.equal(validCalendarDate("2025-02-29"), false);
  assert.equal(validCalendarDate("2025-1-09"), false);
});

test("plan validator preserves decimal strings without numeric conversion", () => {
  const plan = { id: "00000000-0000-4000-8000-000000000006", organizationId: ORG, name: "Annual", price: "300.00", currency: "MAD", durationMonths: 12, isActive: true };
  assert.deepEqual(validatePlan({ ...plan, internal: true }), plan);
  assert.throws(() => validatePlan({ ...plan, price: 300 }));
});

test("membership plan choices allow active plans and only the current inactive plan", () => {
  const activePlan = { id: "00000000-0000-4000-8000-000000000006", organizationId: ORG, name: "Monthly", price: "30.00", currency: "MAD", durationMonths: 1, isActive: true };
  const currentInactivePlan = { ...activePlan, id: "00000000-0000-4000-8000-000000000007", isActive: false };
  const unrelatedInactivePlan = { ...activePlan, id: "00000000-0000-4000-8000-000000000008", isActive: false };
  assert.deepEqual(membershipPlanOptions([activePlan, currentInactivePlan, unrelatedInactivePlan], currentInactivePlan.id), [activePlan, currentInactivePlan]);
});

test("membership detail and edit pages reject a response for a different route id", () => {
  const detail = readFileSync(new URL("./[membershipId]/page.tsx", import.meta.url), "utf8");
  const edit = readFileSync(new URL("./[membershipId]/edit/screen.tsx", import.meta.url), "utf8");
  assert.match(detail, /data\.id\.toLowerCase\(\) !== membershipId\.toLowerCase\(\)/);
  assert.match(edit, /data\.id\.toLowerCase\(\) !== membershipId\.toLowerCase\(\)/);
  assert.match(edit, /isActive: "true"/);
});

test("membership list supports the API member filter, preserves it on pagination, and rejects invalid IDs", () => {
  const filters = membershipFilters({ memberId: membership.memberId.toUpperCase(), status: "active", offset: "25" });
  assert.equal(filters.memberId, membership.memberId);
  const next = new URL(workspaceHref("/dashboard/memberships", ORG, { ...filters, offset: 50 }), "https://test.invalid");
  assert.equal(next.searchParams.get("memberId"), membership.memberId);
  assert.equal(next.searchParams.get("offset"), "50");
  assert.equal(next.searchParams.get("organization"), ORG);
  assert.throws(() => membershipFilters({ memberId: "foreign" }));
  assert.throws(() => membershipFilters({ memberId: [membership.memberId] }));
});

test("non-active provisioning and suspended organizations receive accurate read-only wording", () => {
  const list = readFileSync(new URL("./page.tsx", import.meta.url), "utf8");
  const create = readFileSync(new URL("./new/screen.tsx", import.meta.url), "utf8");
  assert.match(list, /Les abonnements ne peuvent pas être modifiés tant que cette salle n’est pas active/);
  assert.match(create, /Cette salle est en lecture seule tant qu’elle n’est pas active/);
});

test("historical suspended Manager memberships remain visible while active scope stays site-bound", () => {
  const manager = { role: "manager", status: "suspended", sites: [] };
  assert.equal(canDisplayMembershipSite(manager, membership.siteId), true);
  assert.equal(canDisplayMembershipSite({ ...manager, status: "active" }, membership.siteId), false);

  // The site filter has no choices in that context, yet the read is still
  // allowed and every write remains denied.
  assert.equal(canFilterBySite(manager), false);
  assert.equal(canReadMemberships(manager), true);
  assert.equal(canCreateMembership(manager), false);
  assert.equal(canUpdateMembership(manager), false);

  const list = readFileSync(new URL("./page.tsx", import.meta.url), "utf8");
  assert.match(list, /canFilterBySite\(organization\)\s*\?\s*\(/);
});

test("the create and edit surfaces are offered to a custom role only with the API's own grants", () => {
  const site = { id: membership.siteId, name: "S", timezone: "Africa/Casablanca" };
  const base = { id: ORG, name: "Gym", role: "custom", status: "active", sites: [site] };
  // The API requires the action grant plus the memberships.read echo co-grant
  // for every write, and the cross-resource reads a creation depends on.
  const createOnly = { ...base, customRole: { id: "role-2", name: "Create-only", permissions: ["memberships.create"] } };
  const creator = { ...base, customRole: { id: "role-4", name: "Creator", permissions: ["memberships.read", "memberships.create", "periods.generate", "periods.read", "members.read", "plans.read"] } };
  const updateOnly = { ...base, customRole: { id: "role-3", name: "Update-only", permissions: ["memberships.update"] } };
  const editor = { ...base, customRole: { id: "role-5", name: "Editor", permissions: ["memberships.read", "memberships.update"] } };

  // A write grant alone is refused by the API, so the web offers no form.
  assert.equal(canCreateMembership(createOnly), false);
  assert.equal(canUpdateMembership(updateOnly), false);
  assert.equal(canCreateMembership(creator), true);
  assert.equal(canCreateMembershipAtSite(creator, membership.siteId), true);
  // The API requires exactly memberships.update and memberships.read for a
  // PATCH: the web must not ask for more than that, or it would block a role
  // the API accepts from the whole edit surface.
  assert.equal(canUpdateMembership(editor), true);
  assert.equal(canUpdateMembershipAtSite(editor, membership.siteId), true);
  assert.equal(canUpdateMembershipAtSite(editor, "00000000-0000-4000-8000-000000000009"), false);
});

test("the plan of an existing membership is offered only where the API would accept a change", () => {
  const site = { id: membership.siteId, name: "S", timezone: "Africa/Casablanca" };
  const owner = { id: ORG, name: "Gym", role: "owner", status: "active", sites: [site] };
  const manager = { ...owner, role: "manager" };
  const editor = { ...owner, role: "custom", customRole: { id: "role-5", name: "Editor", permissions: ["memberships.read", "memberships.update", "plans.read"] } };
  // A legacy role keeps the plan choice. A custom role never gets one, with or
  // without plans.read: the API refuses a plan correction it cannot observe
  // the billing coverage for.
  assert.equal(canChangeMembershipPlan(owner), true);
  assert.equal(canChangeMembershipPlan(manager), true);
  assert.equal(canChangeMembershipPlan(editor), false);
  // An inactive organization is read-only for everyone.
  assert.equal(canChangeMembershipPlan({ ...owner, status: "suspended" }), false);
});

test("a form that submits the recorded plan and dates produces a status-only update", () => {
  // The agreement guard compares the submitted agreement with the recorded
  // one, so the unchanged plan and dates a locked form submits are not a
  // change. The plan is omitted from the body, so the API is never asked for
  // the plans.read co-grant it needs only for a plan-named request.
  const body = membershipUpdateBody(membership, {
    planId: membership.planId,
    startDate: membership.startDate,
    endDate: membership.endDate,
    status: "suspended",
  });
  assert.deepEqual(body, { startDate: membership.startDate, endDate: membership.endDate, status: "suspended" });
  assert.equal("planId" in body, false);
  // A real plan change is carried, so the API applies its plan-read co-grant.
  const changed = membershipUpdateBody(membership, {
    planId: "00000000-0000-4000-8000-000000000006",
    startDate: membership.startDate,
    endDate: membership.endDate,
    status: "suspended",
  });
  assert.equal(changed.planId, "00000000-0000-4000-8000-000000000006");
});

test("a refused membership operation is described by what the role actually holds", () => {
  const site = { id: membership.siteId, name: "S", timezone: "Africa/Casablanca" };
  const owner = { id: ORG, name: "Gym", role: "owner", status: "active", sites: [site] };
  const editor = { ...owner, role: "custom", customRole: { id: "role-5", name: "Editor", permissions: ["memberships.read", "memberships.update"] } };
  const reader = { ...owner, role: "custom", customRole: { id: "role-1", name: "Reader", permissions: ["memberships.read"] } };
  const memberReader = { ...owner, role: "custom", customRole: { id: "role-7", name: "Member reader", permissions: ["members.read"] } };

  // A legacy role keeps the historical wording.
  assert.equal(membershipForbiddenMessage(owner, "update"), "Vous n’avez pas accès à cette salle ou à ce site.");
  // A role that holds the update grant is never told it has no access to the
  // organization: it is told what the API refused.
  const refused = membershipForbiddenMessage(editor, "update");
  assert.notEqual(refused, "Vous n’avez pas accès à cette salle ou à ce site.");
  assert.match(refused, /seulement le statut enregistré/);
  // A role that holds the read grant but not the write grant is told what it
  // cannot do, not that the whole organization is closed to it.
  assert.equal(membershipForbiddenMessage(reader, "update"), "Votre rôle ne permet pas de modifier les abonnements de cette salle.");
  assert.equal(membershipForbiddenMessage(memberReader, "read"), "Votre rôle ne permet pas de voir les abonnements de cette salle.");
  // The failure message carries the same wording, and the context-free
  // message keeps the historical one.
  assert.equal(membershipFailureMessage("forbidden", { organization: editor, capability: "update" }), refused);
  assert.equal(membershipFailureMessage("forbidden"), "Vous n’avez pas accès à cette salle ou à ce site.");
  assert.equal(membershipFailureMessage("not-found", { organization: editor, capability: "update" }), "Cet abonnement ou une fiche liée n’est pas disponible dans la salle sélectionnée.");
});

test("a refused write names its reason in the API's own order", () => {
  const site = { id: membership.siteId, name: "S", timezone: "Africa/Casablanca" };
  const owner = { id: ORG, name: "Gym", role: "owner", status: "active", sites: [site] };
  const creator = { ...owner, role: "custom", customRole: { id: "role-4", name: "Creator", permissions: ["memberships.read", "memberships.create", "periods.generate", "periods.read", "members.read", "plans.read"] } };
  const createOnly = { ...owner, role: "custom", customRole: { id: "role-2", name: "Create-only", permissions: ["memberships.create"] } };
  const editor = { ...owner, role: "custom", customRole: { id: "role-5", name: "Editor", permissions: ["memberships.read", "memberships.update"] } };
  const reader = { ...owner, role: "custom", customRole: { id: "role-1", name: "Reader", permissions: ["memberships.read"] } };

  // The grants come first: a role that lacks one is told which capability it
  // lacks, whatever the organization state is.
  assert.equal(membershipWriteRefusalMessage(createOnly, "create"), "Votre rôle ne permet pas de créer des abonnements dans cette salle.");
  assert.equal(membershipWriteRefusalMessage(reader, "update"), "Votre rôle ne permet pas de modifier les abonnements de cette salle.");
  // The organization state comes next: a role that holds the route's grants
  // is told that the organization is read-only.
  assert.equal(membershipWriteRefusalMessage({ ...creator, status: "suspended" }, "create"), "Cette salle est en lecture seule tant qu’elle n’est pas active.");
  assert.equal(membershipWriteRefusalMessage({ ...editor, status: "suspended" }, "update"), "Cette salle est en lecture seule tant qu’elle n’est pas active.");
  // A legacy role holds the grants implicitly, so the organization state is
  // the only reason left for it.
  assert.equal(membershipWriteRefusalMessage({ ...owner, status: "suspended" }, "update"), "Cette salle est en lecture seule tant qu’elle n’est pas active.");
  // The site scope comes last: a role that holds the grants in an active
  // organization is refused for the site.
  assert.equal(membershipWriteRefusalMessage(creator, "create"), "Votre rôle ne permet pas de créer un abonnement sur ce site.");
  assert.equal(membershipWriteRefusalMessage(editor, "update"), "Vous ne pouvez pas modifier les abonnements de ce site.");
  assert.equal(membershipWriteRefusalMessage(owner, "create"), "Vous n’avez pas accès à cette salle ou à ce site.");
});

test("a read that names a member is refused for the member read", () => {
  const site = { id: membership.siteId, name: "S", timezone: "Africa/Casablanca" };
  const owner = { id: ORG, name: "Gym", role: "owner", status: "active", sites: [site] };
  const reader = { ...owner, role: "custom", customRole: { id: "role-1", name: "Reader", permissions: ["memberships.read"] } };
  const memberReader = { ...owner, role: "custom", customRole: { id: "role-8", name: "Member reader", permissions: ["memberships.read", "members.read"] } };

  // The API resolves the filtered Member through the Member policies, so the
  // member read decides a read that names a member: the refusal names it.
  assert.equal(membershipForbiddenMessage(reader, "read", { memberFiltered: true }), "Votre rôle ne permet pas de voir les membres : vous ne pouvez donc pas filtrer les abonnements par membre.");
  assert.equal(membershipForbiddenMessage(reader, "read", { memberFiltered: true }), MEMBERSHIP_MEMBER_FILTER_UNAVAILABLE);
  // A plain read keeps the scope wording.
  assert.equal(membershipForbiddenMessage(reader, "read"), "Votre rôle ne permet pas de voir tous les abonnements demandés.");
  // A role that holds the member read is never refused for it.
  assert.equal(membershipForbiddenMessage(memberReader, "read", { memberFiltered: true }), "Votre rôle ne permet pas de voir tous les abonnements demandés.");
  // A legacy role keeps the historical wording: no catalogue key binds it.
  assert.equal(membershipForbiddenMessage(owner, "read", { memberFiltered: true }), "Vous n’avez pas accès à cette salle ou à ce site.");
  // The failure message carries the same wording.
  assert.equal(membershipFailureMessage("forbidden", { organization: reader, capability: "read", request: { memberFiltered: true } }), MEMBERSHIP_MEMBER_FILTER_UNAVAILABLE);
});

test("the list page states the member filter in the refusal it renders", () => {
  // The list page is a Server Component the Node test runner cannot import,
  // so the wiring it carries is asserted on the source: the refusal has to
  // know whether the request named a member, and the page and the refusal
  // share one wording for the filter they hide.
  const list = readFileSync(new URL("./page.tsx", import.meta.url), "utf8");
  assert.match(list, /memberFiltered: Boolean\(filters\.memberId\)/);
  assert.match(list, /\{MEMBERSHIP_MEMBER_FILTER_UNAVAILABLE\}/);
});

test("membership read, create and update are separate capabilities", () => {
  const site = { id: membership.siteId, name: "S", timezone: "Africa/Casablanca" };
  const owner = { id: ORG, name: "Gym", role: "owner", status: "active", sites: [site] };
  const manager = { ...owner, role: "manager" };
  const otherSite = "00000000-0000-4000-8000-000000000009";

  // Legacy Owner/Manager behaviour is unchanged: an active organization with an
  // assigned site may read, create and update memberships there.
  assert.equal(canReadMemberships(owner), true);
  assert.equal(canReadMemberships(manager), true);
  assert.equal(canCreateMembership(owner), true);
  assert.equal(canCreateMembershipAtSite(owner, membership.siteId), true);
  assert.equal(canCreateMembershipAtSite(owner, otherSite), false);
  assert.equal(canUpdateMembership(manager), true);
  assert.equal(canUpdateMembershipAtSite(manager, membership.siteId), true);
  assert.equal(canUpdateMembershipAtSite(manager, otherSite), false);
  // An inactive organization keeps its reads but loses every write.
  assert.equal(canReadMemberships({ ...manager, status: "suspended" }), true);
  assert.equal(canCreateMembership({ ...manager, status: "suspended" }), false);
  assert.equal(canUpdateMembership({ ...manager, status: "suspended" }), false);
  assert.equal(canUpdateMembership({ ...manager, sites: [] }), false);
  // A member filter needs the member read for a custom role only.
  assert.equal(canFilterMembershipsByMember(owner), true);
});

test("a custom role is offered exactly the membership actions it is granted", () => {
  const site = { id: membership.siteId, name: "S", timezone: "Africa/Casablanca" };
  const base = { id: ORG, name: "Gym", role: "custom", status: "active", sites: [site] };
  const readOnly = { ...base, customRole: { id: "role-1", name: "Reader", permissions: ["memberships.read"] } };
  // A write grant alone offers nothing: the API requires the memberships.read
  // echo co-grant, and creation additionally reads a Member and a Plan.
  const createOnly = { ...base, customRole: { id: "role-2", name: "Create-only", permissions: ["memberships.create"] } };
  const updateOnly = { ...base, customRole: { id: "role-3", name: "Update-only", permissions: ["memberships.update"] } };
  const creator = { ...base, customRole: { id: "role-4", name: "Creator", permissions: ["memberships.read", "memberships.create", "periods.generate", "periods.read", "members.read", "plans.read"] } };
  const editor = { ...base, customRole: { id: "role-5", name: "Editor", permissions: ["memberships.read", "memberships.update", "plans.read"] } };
  const combined = { ...base, customRole: { id: "role-6", name: "Full", permissions: ["memberships.read", "memberships.create", "memberships.update", "periods.generate", "periods.read", "members.read", "plans.read"] } };

  assert.equal(canReadMemberships(readOnly), true);
  assert.equal(canCreateMembership(readOnly), false);
  assert.equal(canUpdateMembership(readOnly), false);
  assert.equal(canCreateMembership(createOnly), false);
  assert.equal(canUpdateMembership(createOnly), false);
  assert.equal(canUpdateMembership(updateOnly), false);
  assert.equal(canCreateMembership(creator), true);
  assert.equal(canCreateMembershipAtSite(creator, membership.siteId), true);
  assert.equal(canCreateMembershipAtSite(creator, "00000000-0000-4000-8000-000000000009"), false);
  assert.equal(canUpdateMembership(creator), false);
  assert.equal(canUpdateMembership(editor), true);
  assert.equal(canUpdateMembershipAtSite(editor, membership.siteId), true);
  assert.equal(canCreateMembership(editor), false);
  assert.equal(canCreateMembership(combined), true);
  assert.equal(canUpdateMembership(combined), true);
  // Lifecycle and site assignment still gate granted roles.
  assert.equal(canCreateMembership({ ...combined, status: "suspended", sites: [] }), false);
  assert.equal(canUpdateMembership({ ...combined, status: "suspended", sites: [] }), false);
  assert.equal(canUpdateMembershipAtSite({ ...combined, sites: [] }, membership.siteId), false);
  // The member filter needs the member read.
  assert.equal(canFilterMembershipsByMember(readOnly), false);
  assert.equal(canFilterMembershipsByMember(creator), true);
  // The membership list is a Membership read: a role without that grant is
  // refused the list, exactly as the API refuses it.
  const memberReader = { ...base, customRole: { id: "role-7", name: "Member reader", permissions: ["members.read"] } };
  assert.equal(canReadMemberships(memberReader), false);
  assert.equal(canReadMemberships(readOnly), true);
});

/**
 * The detail page's PREVIOUS decision, kept as a witness.
 *
 * It validated the ids and the site only when BOTH relations succeeded, and a
 * single successful relation was checked for its organization only. A wrong
 * Member id or site therefore passed whenever the Plan was denied or missing.
 */
function previousPageVerdict({ membership: own, member, plan, organizationId }) {
  const organization = organizationId.toLowerCase();
  if (member.ok && plan.ok) {
    const matches = own.organizationId.toLowerCase() === organization &&
      member.data.id.toLowerCase() === own.memberId.toLowerCase() &&
      member.data.organizationId.toLowerCase() === organization &&
      member.data.siteId.toLowerCase() === own.siteId.toLowerCase() &&
      plan.data.id.toLowerCase() === own.planId.toLowerCase() &&
      plan.data.organizationId.toLowerCase() === organization;
    if (!matches) return "contract-error";
  }
  if (member.ok && member.data.organizationId.toLowerCase() !== organization) return "contract-error";
  if (plan.ok && plan.data.organizationId.toLowerCase() !== organization) return "contract-error";
  return "ok";
}

test("membership detail rejects a relation that is not the membership's own", () => {
  const member = { id: membership.memberId, organizationId: ORG, siteId: membership.siteId, firstName: "A", lastName: "B", status: "active" };
  const plan = { id: membership.planId, organizationId: ORG, name: "Monthly", price: "30.00", currency: "MAD", durationMonths: 1, isActive: true };
  const wrongMemberId = { ...member, id: "00000000-0000-4000-8000-000000000006" };
  const wrongMemberSite = { ...member, siteId: "00000000-0000-4000-8000-000000000008" };
  const wrongPlanId = { ...plan, id: "00000000-0000-4000-8000-000000000007" };
  const denied = { ok: false, failure: "forbidden" };
  const missing = { ok: false, failure: "not-found" };

  const verdict = (over) => membershipRelationsVerdict({
    membership,
    member: { ok: true, data: member },
    plan: { ok: true, data: plan },
    organizationId: ORG,
    ...over,
  });

  // Both relations correct.
  assert.deepEqual(verdict({}), { kind: "ok" });

  // The Plan is denied or missing and the Member is not the membership's
  // Member: a contract error, because the successful relation is validated on
  // its own.
  for (const unusable of [denied, missing]) {
    assert.deepEqual(
      verdict({ member: { ok: true, data: wrongMemberId }, plan: unusable }),
      { kind: "contract-error" },
    );
    assert.deepEqual(
      verdict({ member: { ok: true, data: wrongMemberSite }, plan: unusable }),
      { kind: "contract-error" },
    );
    // The previous decision accepted both.
    assert.equal(
      previousPageVerdict({
        membership, member: { ok: true, data: wrongMemberId }, plan: unusable, organizationId: ORG,
      }),
      "ok",
    );
    assert.equal(
      previousPageVerdict({
        membership, member: { ok: true, data: wrongMemberSite }, plan: unusable, organizationId: ORG,
      }),
      "ok",
    );
  }

  // The Member is denied or missing and the Plan is not the membership's Plan.
  for (const unusable of [denied, missing]) {
    assert.deepEqual(
      verdict({ member: unusable, plan: { ok: true, data: wrongPlanId } }),
      { kind: "contract-error" },
    );
    assert.equal(
      previousPageVerdict({
        membership, member: unusable, plan: { ok: true, data: wrongPlanId }, organizationId: ORG,
      }),
      "ok",
    );
  }

  // A correct partial relation set stays usable.
  assert.deepEqual(verdict({ plan: denied }), { kind: "ok" });
  assert.deepEqual(verdict({ plan: missing }), { kind: "ok" });
  assert.deepEqual(verdict({ member: denied }), { kind: "ok" });
  assert.deepEqual(verdict({ member: missing }), { kind: "ok" });

  // The Membership itself must belong to the selected organization.
  assert.deepEqual(
    membershipRelationsVerdict({
      membership: { ...membership, organizationId: "00000000-0000-4000-8000-000000000009" },
      member: { ok: true, data: member },
      plan: { ok: true, data: plan },
      organizationId: ORG,
    }),
    { kind: "contract-error" },
  );

  // An outage still fails the page: it never looks like a missing relation.
  assert.deepEqual(
    verdict({ plan: { ok: false, failure: "unavailable" } }),
    { kind: "failed", failure: "unavailable" },
  );
  assert.deepEqual(
    verdict({ member: { ok: false, failure: "unavailable" } }),
    { kind: "failed", failure: "unavailable" },
  );
});

test("mutation response must match the requested membership identity and fields", () => {
  const expected = {
    organizationId: ORG, siteId: membership.siteId, memberId: membership.memberId, planId: membership.planId,
    startDate: membership.startDate, endDate: membership.endDate, status: membership.status,
  };
  assert.equal(membershipMutationMatches(membership, expected), true);
  assert.equal(membershipMutationMatches({ ...membership, organizationId: membership.siteId }, expected), false);
  assert.equal(membershipMutationMatches(membership, { ...expected, siteId: membership.organizationId }), false);
  assert.equal(membershipMutationMatches(membership, { ...expected, planId: membership.organizationId }), false);
  assert.equal(membershipMutationMatches(membership, { ...expected, id: membership.siteId }), false);
});

test("a lost answer locks the edit form, while a new membership keeps its request key for a safe retry", () => {
  assert.match(form, /disabled=\{editing && Boolean\(state\.outcomeUnknown\)\}/);
  assert.match(form, /Vérifiez l’abonnement avant de réessayer/);
  assert.match(form, /Réessayez avec les mêmes informations/);
});

test("a new membership needs a member, a plan, dates, a price and one of the two choices", () => {
  const data = (changes = {}) => {
    const values = { memberId: membership.memberId, planId: membership.planId, startDate: "2026-12-01", endDate: "2026-12-31", price: "200.00", payment: "cash", pin: "1234", ...changes };
    const filled = new FormData();
    for (const [key, value] of Object.entries(values)) filled.set(key, value);
    return filled;
  };
  assert.deepEqual(membershipCreationFields(data()), {
    memberId: membership.memberId, planId: membership.planId, startDate: "2026-12-01", endDate: "2026-12-31", price: "200.00", payment: "cash", pin: "1234",
  });
  assert.equal(membershipCreationFields(data({ payment: "later", pin: "" })).pin, null);
  for (const bad of [{ payment: "" }, { payment: "card" }, { payment: "later" }, { price: "200" }, { endDate: "2026-11-30" }, { memberId: "x" }, { pin: "12" }]) {
    assert.equal(membershipCreationFields(data(bad)), null, JSON.stringify(bad));
  }
});
