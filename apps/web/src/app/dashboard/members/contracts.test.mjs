import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

import {
  canArchiveMember,
  canAssignCoverageBatch,
  canCreateMember,
  canCreateMemberAtSite,
  canEditMemberSite,
  canMoveMember,
  canFilterBySite,
  canReadMembershipSummary,
  customGrantedPermissions,
  memberDetailHref,
  memberFailureMessage,
  memberListHref,
  memberPageResponseValidator,
  memberResponseValidator,
  memberSiteName,
  validateMember,
  validateMemberPage,
} from "./contracts.ts";
import { memberProfileValidator } from "./profile-reminders.ts";
import { confirmedDuplicates, createdOrDuplicateWarning, setConfirmedDuplicates } from "./possible-duplicates.ts";

const ORG = "00000000-0000-4000-8000-000000000001";
const SITE_A = "00000000-0000-4000-8000-000000000021";
const MEMBER = {
  id: "00000000-0000-4000-8000-000000000055",
  organizationId: ORG,
  siteId: SITE_A,
  memberCode: "111",
  memberNumber: "GT-000011",
  fullName: "Ranya Idrissi",
  firstName: "Ranya",
  lastName: "Idrissi",
  phone: null,
  email: "ranya@example.test",
  status: "active",
  photoVersion: null,
  archivedAt: null,
  createdAt: "2026-10-12T12:00:00.000Z",
  updatedAt: "2026-10-12T12:00:00.000Z",
};

test("member validators accept canonical resource and bounded page contract", () => {
  assert.deepEqual(validateMember(MEMBER), MEMBER);
  assert.deepEqual(validateMemberPage({ items: [MEMBER], limit: 25, offset: 0, hasMore: false }), {
    items: [MEMBER], limit: 25, offset: 0, hasMore: false,
  });
});

test("member timestamps must be real UTC dates", () => {
  for (const createdAt of ["2026-02-29T12:00:00Z", "2026-01-01T24:00:00Z", "2026-01-01T00:00:00+01:00"]) {
    assert.throws(() => validateMember({ ...MEMBER, createdAt }));
  }
  const updatedAt = "2028-02-29T23:59:59.123456Z";
  assert.equal(validateMember({ ...MEMBER, updatedAt }).updatedAt, updatedAt);
});

test("a response from the previous API has no member number and stays valid", () => {
  const { memberNumber: _absent, ...previous } = MEMBER;
  assert.equal("memberNumber" in previous, false);
  assert.deepEqual(memberResponseValidator(ORG, MEMBER.id)(previous), { ...MEMBER, memberNumber: null });
  assert.deepEqual(memberPageResponseValidator(ORG, 25, 0)({ items: [previous, MEMBER], limit: 25, offset: 0, hasMore: false }).items, [
    { ...MEMBER, memberNumber: null }, MEMBER,
  ]);
  assert.equal(validateMember({ ...MEMBER, memberNumber: "GT-9223372036854775807" }).memberNumber, "GT-9223372036854775807");
});

test("a member keeps its short code, and an API without codes stays valid", () => {
  assert.equal(validateMember(MEMBER).memberCode, "111");
  const { memberCode: _absent, ...previous } = MEMBER;
  for (const response of [previous, { ...MEMBER, memberCode: null }]) {
    assert.deepEqual(validateMember(response), { ...MEMBER, memberCode: null });
  }
  for (const memberCode of ["099", "GT-1", 124, ""]) assert.throws(() => validateMember({ ...MEMBER, memberCode }), JSON.stringify(memberCode));
});

test("a possible duplicate keeps only its allowed fields and an end date only when the API sends one", () => {
  const validate = createdOrDuplicateWarning(memberResponseValidator(ORG));
  const match = { id: MEMBER.id, memberCode: "124", fullName: "Karim Alaoui", firstName: "Karim", lastName: "Alaoui", siteId: SITE_A, siteName: "Centre", samePhone: true, sameName: false };
  const other = (n) => ({ ...match, id: `00000000-0000-4000-8000-00000000006${n}` });
  assert.deepEqual(validate(MEMBER), MEMBER, "an answer without a warning is the created member");
  assert.deepEqual(validate({ possibleDuplicates: [{ ...match, phone: "+212600000001" }] }), { possibleDuplicates: [match] });
  assert.deepEqual(validate({ possibleDuplicates: [{ ...match, archived: true }] }), { possibleDuplicates: [{ ...match, archived: true }] });
  for (const membershipEndDate of [null, "2026-12-31"]) {
    assert.deepEqual(validate({ possibleDuplicates: [{ ...match, membershipEndDate }] }), { possibleDuplicates: [{ ...match, membershipEndDate }] });
  }
  for (const possibleDuplicates of [
    null, [], [null], [match, match], [0, 1, 2, 3, 4, 5].map(other),
    ...[{ id: "x" }, { memberCode: null }, { memberCode: 124 }, { siteId: "x" }, { siteName: null }, { firstName: 1 }, { samePhone: "yes" },
      { sameName: undefined }, { membershipEndDate: "31/12/2026" }].map((bad) => [{ ...match, ...bad }]),
  ]) assert.throws(() => validate({ possibleDuplicates }), undefined, JSON.stringify(possibleDuplicates));
});

test("confirmed duplicates survive the form and a forged list is refused", () => {
  const data = new FormData();
  assert.deepEqual(confirmedDuplicates(data), []);
  for (const ids of [[], [MEMBER.id, SITE_A]]) {
    setConfirmedDuplicates(data, ids);
    assert.deepEqual(confirmedDuplicates(data), ids);
  }
  for (const ids of [["x"], [MEMBER.id, MEMBER.id], Array.from({ length: 6 }, (_, n) => `00000000-0000-4000-8000-00000000006${n}`)]) {
    setConfirmedDuplicates(data, ids);
    assert.equal(confirmedDuplicates(data), null);
  }
});

test("a member site is named from the authorized sites of the page", () => {
  const organization = { id: ORG, name: "Gym", role: "manager", status: "active", sites: [{ id: SITE_A, name: "Centre", timezone: "Africa/Casablanca" }] };
  assert.equal(memberSiteName(organization, SITE_A.toUpperCase()), "Centre");
  assert.equal(memberSiteName(organization, "00000000-0000-4000-8000-000000000022"), "Ancien site autorisé");
  assert.equal(memberSiteName({ ...organization, sites: [] }, SITE_A), "Ancien site autorisé");
});

test("member responses bind organization and identity and return only allowlisted fields", () => {
  const response = { ...MEMBER, internalNote: "must not reach the UI" };
  assert.deepEqual(memberResponseValidator(ORG, MEMBER.id)(response), MEMBER);
  assert.throws(() => memberResponseValidator("00000000-0000-4000-8000-000000000002")(MEMBER));
  assert.throws(() => memberResponseValidator(ORG, "00000000-0000-4000-8000-000000000056")(MEMBER));
});

test("only the profile keeps the confirmed reminders, at most five and in their exact shape", () => {
  const reminder = { id: MEMBER.id, kind: "expired", language: "fr", subjectDate: "2026-12-01", sentAt: "2026-12-28T10:00:00.000Z", sentByName: "Hamza" };
  const profile = memberProfileValidator(ORG, MEMBER.id);
  assert.deepEqual(profile({ ...MEMBER, reminders: [reminder] }), { ...MEMBER, reminders: [reminder] });
  assert.deepEqual(profile({ ...MEMBER, reminders: [] }).reminders, []);
  assert.equal(profile({ ...MEMBER, reminders: null }).reminders, null);
  assert.equal(profile(MEMBER).reminders, null);
  for (const reminders of ["none", Array(6).fill(reminder), [{ ...reminder, phone: "+212612345678" }], [{ ...reminder, kind: "receipt" }]]) {
    assert.throws(() => profile({ ...MEMBER, reminders }));
  }
  assert.throws(() => profile({ ...MEMBER, id: ORG, reminders: [] }));
  assert.deepEqual(memberResponseValidator(ORG, MEMBER.id)({ ...MEMBER, reminders: [reminder] }), MEMBER);
});

test("member page response enforces requested page bounds and organization per item", () => {
  const validate = memberPageResponseValidator(ORG, 25, 0);
  assert.deepEqual(validate({ items: [MEMBER], limit: 25, offset: 0, hasMore: false }), {
    items: [MEMBER], limit: 25, offset: 0, hasMore: false,
  });
  assert.throws(() => validate({ items: [MEMBER], limit: 50, offset: 0, hasMore: false }));
  assert.throws(() => validate({ items: [MEMBER], limit: 25, offset: 25, hasMore: false }));
  assert.throws(() => validate({ items: Array(26).fill(MEMBER), limit: 25, offset: 0, hasMore: false }));
  assert.throws(() => validate({
    items: [{ ...MEMBER, organizationId: "00000000-0000-4000-8000-000000000002" }],
    limit: 25,
    offset: 0,
    hasMore: false,
  }));
});

test("member navigation round-trips only list filters and keeps profile pagination separate", () => {
  const filters = { q: "QA & List + Page", siteId: SITE_A, status: "active", offset: "25" };
  const profile = new URL(memberDetailHref(MEMBER.id, ORG, filters, 50), "https://gym.test");
  assert.deepEqual(Object.fromEntries(profile.searchParams), { organization: ORG, ...filters, membershipOffset: "50" });
  const both = new URL(memberDetailHref(MEMBER.id, ORG, filters, 50, 12), "https://gym.test");
  assert.deepEqual(Object.fromEntries(both.searchParams), { organization: ORG, ...filters, membershipOffset: "50", periodOffset: "12" });
  const list = new URL(memberListHref(ORG, {
    ...Object.fromEntries(profile.searchParams), organization: "untrusted", returnTo: "https://other.test",
  }), "https://gym.test");
  assert.equal(list.pathname, "/dashboard/members");
  assert.deepEqual(Object.fromEntries(list.searchParams), { organization: ORG, ...filters });
  assert.equal(memberListHref(ORG, { status: ["active", "inactive"], offset: "" }), `/dashboard/members?organization=${ORG}&status=active&status=inactive&offset=`);
});

test("member validators reject malformed ids, statuses, contacts, and page envelopes", () => {
  for (const invalid of [
    { ...MEMBER, organizationId: "foreign" },
    { ...MEMBER, status: "deleted" },
    { ...MEMBER, email: 7 },
    { ...MEMBER, memberNumber: 11 },
    { ...MEMBER, memberNumber: "" },
    { ...MEMBER, memberNumber: "GT-11" },
    { ...MEMBER, memberNumber: "000011" },
    { ...MEMBER, siteId: "00000000-0000-0000-0000-000000000021" },
  ]) assert.throws(() => validateMember(invalid));
  assert.throws(() => validateMemberPage({ items: [null], limit: 25, offset: 0, hasMore: false }));
  assert.throws(() => validateMemberPage({ items: [], limit: 1000000, offset: 0, hasMore: "no" }));
});

test("context-assigned sites in active organizations can mutate members", () => {
  const activeOwner = { id: ORG, name: "Gym", role: "owner", status: "active", sites: [{ id: SITE_A, name: "A", timezone: "Africa/Casablanca" }] };
  const activeManager = { ...activeOwner, role: "manager" };
  assert.equal(canEditMemberSite(activeOwner, SITE_A), true);
  assert.equal(canEditMemberSite(activeManager, SITE_A), true);
  assert.equal(canEditMemberSite(activeManager, "00000000-0000-4000-8000-000000000022"), false);
  assert.equal(canEditMemberSite({ ...activeManager, sites: [] }, SITE_A), false);
  assert.equal(canEditMemberSite({ ...activeManager, status: "suspended", sites: [] }, SITE_A), false);
  assert.equal(canEditMemberSite({ ...activeOwner, status: "provisioning" }, SITE_A), false);
  assert.equal(canCreateMember(activeOwner), true);
  assert.equal(canCreateMember(activeManager), true);
  assert.equal(canCreateMember({ ...activeManager, sites: [] }), false);
  assert.equal(canCreateMemberAtSite(activeManager, SITE_A), true);
  assert.equal(canCreateMemberAtSite(activeManager, "00000000-0000-4000-8000-000000000022"), false);
});

test("site filtering is offered only where context exposes site choices", () => {
  const site = { id: SITE_A, name: "A", timezone: "Africa/Casablanca" };
  const activeOwner = { id: ORG, name: "Gym", role: "owner", status: "active", sites: [site] };
  const activeManager = { ...activeOwner, role: "manager" };
  const suspendedManager = { ...activeManager, status: "suspended", sites: [] };
  assert.equal(canFilterBySite(activeOwner), true);
  assert.equal(canFilterBySite(activeManager), true);
  assert.equal(canFilterBySite({ ...activeOwner, status: "suspended" }), true);
  assert.equal(canFilterBySite({ ...activeManager, sites: [] }), false);
  assert.equal(canFilterBySite(suspendedManager), false);

  // Suppressing the control narrows no API scope: a suspended Manager's
  // historical member at a site absent from context still validates, while
  // every write capability stays denied for the same context.
  const historical = { ...MEMBER, siteId: "00000000-0000-4000-8000-000000000022" };
  assert.deepEqual(
    memberPageResponseValidator(ORG, 25, 0)({ items: [historical], limit: 25, offset: 0, hasMore: false }).items,
    [historical],
  );
  assert.equal(canCreateMember(suspendedManager), false);
  assert.equal(canEditMemberSite(suspendedManager, historical.siteId), false);

  const list = readFileSync(new URL("./page.tsx", import.meta.url), "utf8");
  assert.match(list, /canFilterBySite\(organization\)\s*\?\s*\(/);
});

test("a custom role is offered exactly the member actions it is granted", () => {
  const site = { id: SITE_A, name: "A", timezone: "Africa/Casablanca" };
  const base = { id: ORG, name: "Gym", role: "custom", status: "active", sites: [site] };
  const readOnly = { ...base, customRole: { id: "role-1", name: "Reader", permissions: ["members.read"] } };
  // Write-only stored grants offer no control: the API requires the read
  // co-grant for the contracted echo, so the UI must not offer the form.
  const createOnly = { ...base, customRole: { id: "role-2", name: "Create-only", permissions: ["members.create"] } };
  const updateOnly = { ...base, customRole: { id: "role-3", name: "Update-only", permissions: ["members.update"] } };
  const creator = { ...base, customRole: { id: "role-4", name: "Creator", permissions: ["members.read", "members.create"] } };
  const editor = { ...base, customRole: { id: "role-5", name: "Editor", permissions: ["members.read", "members.update"] } };
  const combined = { ...base, customRole: { id: "role-6", name: "Full", permissions: ["members.read", "members.create", "members.update"] } };
  // Grants are independent and write grants need the read co-grant: neither
  // write-only combination receives any control.
  assert.equal(canCreateMember(readOnly), false);
  assert.equal(canEditMemberSite(readOnly, SITE_A), false);
  assert.equal(canCreateMember(createOnly), false);
  assert.equal(canCreateMemberAtSite(createOnly, SITE_A), false);
  assert.equal(canEditMemberSite(createOnly, SITE_A), false);
  assert.equal(canCreateMember(updateOnly), false);
  assert.equal(canEditMemberSite(updateOnly, SITE_A), false);
  assert.equal(canCreateMember(creator), true);
  assert.equal(canCreateMemberAtSite(creator, SITE_A), true);
  assert.equal(canCreateMemberAtSite(creator, "00000000-0000-4000-8000-000000000022"), false);
  assert.equal(canEditMemberSite(creator, SITE_A), false);
  assert.equal(canCreateMember(editor), false);
  assert.equal(canEditMemberSite(editor, SITE_A), true);
  assert.equal(canCreateMember(combined), true);
  assert.equal(canEditMemberSite(combined, SITE_A), true);
  // Lifecycle and site assignment still gate granted roles.
  assert.equal(canCreateMember({ ...combined, status: "suspended", sites: [] }), false);
  assert.equal(canEditMemberSite({ ...combined, status: "suspended", sites: [] }, SITE_A), false);
  assert.equal(canEditMemberSite({ ...combined, sites: [] }, SITE_A), false);
  // The permission list is a render hint, never authorization: legacy roles
  // expose no grant list.
  assert.deepEqual(customGrantedPermissions(combined), ["members.read", "members.create", "members.update"]);
  assert.deepEqual(customGrantedPermissions({ ...combined, role: "manager" }), []);
  assert.deepEqual(customGrantedPermissions({ ...base }), []);
});

test("custom-role creation guard is enforced on the member creation surface", () => {
  // /dashboard/members/new is reachable by direct URL, so the page must refuse
  // without the live members.create grant as well as the gated list link.
  const create = readFileSync(new URL("./new/page.tsx", import.meta.url), "utf8");
  assert.match(create, /ne permet pas de créer un membre/);
  assert.match(create, /canCreateMember/);
  // The denied reason follows the effective rule (action + read co-grant),
  // not the stored action grant alone.
  assert.match(create, /customRoleAllows/);
  const list = readFileSync(new URL("./page.tsx", import.meta.url), "utf8");
  assert.match(list, /canCreateMember/);
  assert.doesNotMatch(list, /organization\.role !== "custom"/);
});

test("write-only roles receive no edit surface", () => {
  // The detail and edit routes gate on the same effective capability: a role
  // with members.update but without members.read sees no Edit control and a
  // read-only screen, never an unusable form.
  const detail = readFileSync(new URL("./[memberId]/screen.tsx", import.meta.url), "utf8");
  assert.match(detail, /canEditMemberSite/);
  const edit = readFileSync(new URL("./[memberId]/edit/screen.tsx", import.meta.url), "utf8");
  assert.match(edit, /canEditMemberSite/);
});

test("member failure messages include a safe fallback", () => {
  assert.match(memberFailureMessage("unauthenticated"), /Reconnectez-vous/);
  assert.match(memberFailureMessage("forbidden"), /pas accès/);
  assert.match(memberFailureMessage("validation"), /informations du membre/);
  assert.equal(memberFailureMessage("unavailable"), "Les membres sont temporairement indisponibles. Réessayez dans un instant.");
  assert.equal(memberFailureMessage("private unexpected detail"), memberFailureMessage("unavailable"));
});


test("a refused phone keeps every other value typed in the member form", () => {
  const form = readFileSync(new URL("./_components/member-form.tsx", import.meta.url), "utf8");
  assert.match(form, /event\.preventDefault\(\)/, "a submit handled by the form action makes React reset the site and status selects");
  assert.match(form, /startTransition\(\(\) => formAction\(data\)\)/);
  for (const field of ["siteId", "fullName", "phone", "email", "status"]) {
    assert.ok(form.includes(`{...controlled("${field}")}`), field);
  }
});

test("member contact failures give safe correction guidance only for validation", () => {
  assert.match(memberFailureMessage("validation", "INVALID_MEMBER_PHONE"), /06 12 34 56 78 ou \+212 6 12 34 56 78, ou un numéro étranger/);
  assert.match(memberFailureMessage("validation", "INVALID_MEMBER_EMAIL"), /adresse e-mail valide/);
  assert.equal(memberFailureMessage("validation", "UNRECOGNIZED"), memberFailureMessage("validation"));
  assert.equal(memberFailureMessage("forbidden", "INVALID_MEMBER_PHONE"), memberFailureMessage("forbidden"));
});

test("only the owner or a custom role with the permission and the member's site is offered a move", () => {
  const sites = [{ id: SITE_A, name: "Casa", timezone: "Africa/Casablanca" }, { id: "00000000-0000-4000-8000-000000000022", name: "Rabat", timezone: "Africa/Casablanca" }];
  const owner = { id: ORG, name: "Gym", role: "owner", status: "active", sites };
  const custom = (permissions) => ({ ...owner, role: "custom", customRole: { id: "role-1", name: "Accueil", permissions } });
  assert.equal(canMoveMember(owner, SITE_A), true);
  assert.equal(canMoveMember(custom(["members.read", "members.move"]), SITE_A), true);
  assert.equal(canMoveMember({ ...owner, role: "manager" }, SITE_A), false);
  assert.equal(canMoveMember({ ...owner, status: "suspended" }, SITE_A), false);
  assert.equal(canMoveMember({ ...owner, sites: sites.slice(0, 1) }, SITE_A), false);
  assert.equal(canMoveMember(custom(["members.move"]), SITE_A), false);
  assert.equal(canMoveMember(custom(["members.read", "members.update"]), SITE_A), false);
  assert.equal(canMoveMember(custom(["members.read", "members.move"]), "00000000-0000-4000-8000-000000000023"), false);
});

test("only the owner or a custom role with the permission and the member's site is offered the archive", () => {
  const owner = { id: ORG, name: "Gym", role: "owner", status: "active", sites: [{ id: SITE_A, name: "Casa", timezone: "Africa/Casablanca" }] };
  const custom = (permissions) => ({ ...owner, role: "custom", customRole: { id: "role-1", name: "Accueil", permissions } });
  assert.equal(canArchiveMember(owner, SITE_A), true);
  assert.equal(canArchiveMember(custom(["members.read", "members.archive"]), SITE_A), true);
  assert.equal(canArchiveMember({ ...owner, role: "manager" }, SITE_A), false);
  assert.equal(canArchiveMember({ ...owner, status: "suspended" }, SITE_A), false);
  assert.equal(canArchiveMember(custom(["members.archive"]), SITE_A), false);
  assert.equal(canArchiveMember(custom(["members.read", "members.update"]), SITE_A), false);
  assert.equal(canArchiveMember(custom(["members.read", "members.archive"]), "00000000-0000-4000-8000-000000000023"), false);
});

test("an archive date must be a real UTC date, and an API without archives stays valid", () => {
  const archivedAt = "2026-12-28T13:00:00.000Z";
  assert.equal(validateMember({ ...MEMBER, archivedAt }).archivedAt, archivedAt);
  const { archivedAt: _absent, ...previous } = MEMBER;
  assert.equal(validateMember(previous).archivedAt, null);
  for (const wrong of ["28/12/2026", true, 5]) assert.throws(() => validateMember({ ...MEMBER, archivedAt: wrong }));
});

test("validateMember accepts full-name-only members (multi-word, single-word, Arabic) and legacy fallback", () => {
  const arabic = validateMember({
    ...MEMBER,
    fullName: "يوسف بن علي العلوي",
    firstName: "يوسف بن علي العلوي",
    lastName: "",
  });
  assert.equal(arabic?.fullName, "يوسف بن علي العلوي");
  assert.equal(arabic?.lastName, "");

  const singleWord = validateMember({
    ...MEMBER,
    fullName: "Youssef",
    firstName: "Youssef",
    lastName: "",
  });
  assert.equal(singleWord?.fullName, "Youssef");

  const { fullName: _omitted, ...legacyPayload } = MEMBER;
  const legacyOnly = validateMember(legacyPayload);
  assert.equal(legacyOnly?.fullName, "Ranya Idrissi");
});

test("coverage assignment is offered to active owners and the coverage filter follows summary access", () => {
  const site = { id: SITE_A, name: "A", timezone: "Africa/Casablanca" };
  const owner = { id: ORG, name: "Gym", role: "owner", status: "active", sites: [site] };
  const manager = { ...owner, role: "manager" };
  const custom = (permissions) => ({ ...owner, role: "custom", customRole: { id: "role-1", name: "Role", permissions } });
  assert.equal(canAssignCoverageBatch(owner), true);
  assert.equal(canAssignCoverageBatch({ ...owner, status: "suspended" }), false);
  assert.equal(canAssignCoverageBatch(manager), false);
  assert.equal(canAssignCoverageBatch(custom(["memberships.create", "memberships.read"])), false);
  for (const [organization, readable] of [
    [owner, true], [manager, true], [{ ...owner, status: "suspended" }, true], [{ ...owner, status: "provisioning" }, true],
    [custom(["memberships.read", "periods.read"]), true],
    [custom(["memberships.read"]), false], [custom(["periods.read"]), false], [custom(["members.read"]), false],
  ]) assert.equal(canReadMembershipSummary(organization), readable, `${organization.role} ${organization.status} ${JSON.stringify(organization.customRole?.permissions)}`);
});

test("the coverage filter stays in list, profile and return links", () => {
  const filters = { q: "Amine", siteId: SITE_A, status: "inactive", coverage: "none", offset: "25" };
  assert.equal(
    memberListHref(ORG, filters),
    `/dashboard/members?organization=${ORG}&q=Amine&siteId=${SITE_A}&status=inactive&coverage=none&offset=25`,
  );
  const detail = new URL(memberDetailHref(MEMBER.id, ORG, filters, 50), "https://gym.test");
  assert.deepEqual(Object.fromEntries(detail.searchParams), { organization: ORG, ...filters, membershipOffset: "50" });
  const back = new URL(memberListHref(ORG, { ...Object.fromEntries(detail.searchParams), organization: "untrusted", membershipOffset: "50" }), "https://gym.test");
  assert.deepEqual(Object.fromEntries(back.searchParams), { organization: ORG, ...filters });
});
