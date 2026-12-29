import assert from "node:assert/strict";
import test from "node:test";

import {
  AUTO_ARCHIVE_CONFLICT_MESSAGE,
  AUTO_ARCHIVE_UNCERTAIN_MESSAGE,
  autoArchiveArchivedQuery,
  autoArchiveArchivedValidator,
  autoArchiveHref,
  autoArchiveKeepValidator,
  autoArchivePageValidator,
  autoArchiveReasonText,
  autoArchiveTotalText,
  autoArchiveUpcomingQuery,
  autoArchiveUpcomingValidator,
  keepFailureMessage,
  parseAutoArchiveQuery,
} from "./contracts.ts";

const id = (n) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const ORGANIZATION = id(1);
const SITE = id(2);
const MEMBER = id(3);
const OTHER = id(99);

const upcomingItem = (overrides = {}) => ({
  memberId: MEMBER,
  fullName: "Youssef Alami",
  memberCode: "128",
  siteId: SITE,
  archiveOn: "2027-07-10",
  since: "2027-01-10",
  reason: "coverage_ended",
  ...overrides,
});

const archivedItem = (overrides = {}) => ({
  memberId: MEMBER,
  fullName: "Youssef Alami",
  memberCode: "128",
  siteId: SITE,
  archivedAt: "2027-07-10T02:14:05.123Z",
  stillArchived: true,
  ...overrides,
});

test("upcoming pages keep only the contracted item fields and cursor bounds", () => {
  const payload = {
    total: 12,
    nextCursor: "cursor-1",
    items: [upcomingItem({ internalNote: "must not reach the UI" })],
    extra: "ignored",
  };
  assert.deepEqual(autoArchiveUpcomingValidator()(payload), {
    total: 12,
    nextCursor: "cursor-1",
    items: [upcomingItem()],
  });
  assert.deepEqual(autoArchivePageValidator("upcoming")(payload), {
    view: "upcoming",
    page: { total: 12, nextCursor: "cursor-1", items: [upcomingItem()] },
  });
  assert.deepEqual(autoArchivePageValidator("archived")({ nextCursor: null, items: [] }), {
    view: "archived",
    page: { nextCursor: null, items: [] },
  });
});

test("upcoming pages reject missing fields, wrong types and oversized lists", () => {
  for (const field of ["memberId", "fullName", "memberCode", "siteId", "archiveOn", "since", "reason"]) {
    const item = upcomingItem();
    delete item[field];
    assert.throws(() => autoArchiveUpcomingValidator()({ total: 1, nextCursor: null, items: [item] }), undefined, field);
  }
  for (const bad of [
    upcomingItem({ memberId: "not-a-uuid" }),
    upcomingItem({ memberId: OTHER }),
    upcomingItem({ fullName: "   " }),
    upcomingItem({ fullName: 12 }),
    upcomingItem({ memberCode: "099" }),
    upcomingItem({ memberCode: 128 }),
    upcomingItem({ siteId: "not-a-uuid" }),
    upcomingItem({ archiveOn: "10/07/2027" }),
    upcomingItem({ archiveOn: "2027-02-29" }),
    upcomingItem({ since: "2027-01-10T00:00:00Z" }),
    upcomingItem({ reason: "unknown" }),
    upcomingItem({ reason: null }),
  ]) {
    assert.throws(() => autoArchiveUpcomingValidator()({ total: 1, nextCursor: null, items: [bad] }), undefined, JSON.stringify(bad));
  }
  for (const envelope of [
    null,
    [],
    { total: -1, nextCursor: null, items: [] },
    { total: 1.5, nextCursor: null, items: [] },
    { total: "1", nextCursor: null, items: [] },
    { total: 0, nextCursor: 12, items: [] },
    { total: 0, nextCursor: "", items: [] },
    { total: 0, nextCursor: "x".repeat(201), items: [] },
    { total: 0, nextCursor: null, items: "none" },
    { total: 0, nextCursor: null, items: Array(26).fill(upcomingItem()) },
  ]) {
    assert.throws(() => autoArchiveUpcomingValidator()(envelope), undefined, JSON.stringify(envelope));
  }
  assert.throws(() => autoArchiveUpcomingValidator(1)({ total: 2, nextCursor: null, items: [upcomingItem(), upcomingItem()] }));
});

test("archived pages bind UTC timestamps, booleans and bounded cursors", () => {
  const payload = { nextCursor: null, items: [archivedItem({ hidden: "drop me" })], total: 99 };
  assert.deepEqual(autoArchiveArchivedValidator()(payload), {
    nextCursor: null,
    items: [archivedItem()],
  });
  assert.deepEqual(
    autoArchiveArchivedValidator()({ nextCursor: "next-cursor", items: [archivedItem({ stillArchived: false })] }),
    { nextCursor: "next-cursor", items: [archivedItem({ stillArchived: false })] },
  );
  for (const field of ["memberId", "fullName", "memberCode", "siteId", "archivedAt", "stillArchived"]) {
    const item = archivedItem();
    delete item[field];
    assert.throws(() => autoArchiveArchivedValidator()({ nextCursor: null, items: [item] }), undefined, field);
  }
  for (const bad of [
    archivedItem({ memberId: "not-a-uuid" }),
    archivedItem({ fullName: " " }),
    archivedItem({ memberCode: "099" }),
    archivedItem({ siteId: "not-a-uuid" }),
    archivedItem({ archivedAt: "2027-07-10T02:14:05+01:00" }),
    archivedItem({ archivedAt: "2027-07-10" }),
    archivedItem({ stillArchived: "yes" }),
  ]) {
    assert.throws(() => autoArchiveArchivedValidator()({ nextCursor: null, items: [bad] }), undefined, JSON.stringify(bad));
  }
  assert.throws(() => autoArchiveArchivedValidator()({ nextCursor: "x".repeat(201), items: [] }));
  assert.throws(() => autoArchiveArchivedValidator(1)({ nextCursor: null, items: [archivedItem(), archivedItem()] }));
});

test("keep responses require the requested member and a calendar date", () => {
  const validate = autoArchiveKeepValidator(MEMBER);
  assert.deepEqual(validate({ memberId: MEMBER.toUpperCase(), keptUntil: "2027-12-24", ignored: true }), {
    memberId: MEMBER.toUpperCase(),
    keptUntil: "2027-12-24",
  });
  for (const payload of [
    null,
    {},
    { memberId: MEMBER },
    { keptUntil: "2027-12-24" },
    { memberId: OTHER, keptUntil: "2027-12-24" },
    { memberId: "not-a-uuid", keptUntil: "2027-12-24" },
    { memberId: MEMBER, keptUntil: "24/12/2027" },
    { memberId: MEMBER, keptUntil: "2027-02-29" },
  ]) {
    assert.throws(() => validate(payload), undefined, JSON.stringify(payload));
  }
});

test("query, page and href helpers always scope to the selected gym", () => {
  assert.deepEqual(parseAutoArchiveQuery({ organization: ORGANIZATION }), { view: "upcoming", date: null, after: null });
  assert.deepEqual(
    parseAutoArchiveQuery({ organization: ORGANIZATION, view: "archived", date: "2027-07-10", after: "cursor-1" }),
    { view: "archived", date: "2027-07-10", after: "cursor-1" },
  );
  assert.deepEqual(parseAutoArchiveQuery({ organization: ORGANIZATION, date: "2027-07-10" }), {
    view: "upcoming",
    date: null,
    after: null,
  });
  for (const params of [
    { organization: ORGANIZATION, view: "upcoming" },
    { organization: ORGANIZATION, view: ["archived"] },
    { organization: ORGANIZATION, view: "other" },
    { organization: ORGANIZATION, view: "archived", date: "10/07/2027" },
    { organization: ORGANIZATION, view: "archived", date: "2027-02-29" },
    { organization: ORGANIZATION, date: ["2027-07-10"] },
    { organization: ORGANIZATION, after: "" },
    { organization: ORGANIZATION, after: "x".repeat(201) },
    { organization: ORGANIZATION, after: ["cursor-1"] },
  ]) {
    assert.equal(parseAutoArchiveQuery(params), null, JSON.stringify(params));
  }

  assert.equal(autoArchiveUpcomingQuery(null).toString(), "limit=25");
  assert.equal(autoArchiveUpcomingQuery("cursor-1").toString(), "limit=25&after=cursor-1");
  assert.equal(autoArchiveArchivedQuery(null, null).toString(), "limit=25");
  assert.equal(autoArchiveArchivedQuery("2027-07-10", "cursor-1").toString(), "limit=25&date=2027-07-10&after=cursor-1");

  assert.equal(autoArchiveHref(ORGANIZATION), `/dashboard/members/auto-archive?organization=${ORGANIZATION}`);
  assert.equal(
    autoArchiveHref(ORGANIZATION, "upcoming", { after: "cursor-1", date: "2027-07-10" }),
    `/dashboard/members/auto-archive?organization=${ORGANIZATION}&after=cursor-1`,
  );
  assert.equal(
    autoArchiveHref(ORGANIZATION, "archived"),
    `/dashboard/members/auto-archive?organization=${ORGANIZATION}&view=archived`,
  );
  assert.equal(
    autoArchiveHref(ORGANIZATION, "archived", { date: "2027-07-10", after: "cursor-1" }),
    `/dashboard/members/auto-archive?organization=${ORGANIZATION}&view=archived&date=2027-07-10&after=cursor-1`,
  );
});

test("reasons and totals are written in French", () => {
  assert.equal(autoArchiveReasonText(upcomingItem({ reason: "coverage_ended", since: "2027-01-10" })), "Abonnement terminé le 10/01/2027");
  assert.equal(autoArchiveReasonText(upcomingItem({ reason: "never_subscribed", since: "2027-02-03" })), "Inscrit le 03/02/2027, sans abonnement");
  assert.equal(autoArchiveReasonText(upcomingItem({ reason: "returned", since: "2027-03-04" })), "Réactivé le 04/03/2027, sans nouvel abonnement");
  assert.equal(autoArchiveReasonText(upcomingItem({ reason: "kept", since: "2027-04-05" })), "Archivage repoussé le 05/04/2027, sans nouvel abonnement");
  assert.equal(autoArchiveTotalText(1), "1 membre sera archivé automatiquement");
  assert.equal(autoArchiveTotalText(12), "12 membres seront archivés automatiquement");
  assert.equal(AUTO_ARCHIVE_CONFLICT_MESSAGE, "Ce membre n’est plus dans la liste : il a été renouvelé, gardé ou archivé.");
  assert.match(AUTO_ARCHIVE_UNCERTAIN_MESSAGE, /Réessayez/);
});

test("keep failures use the shared member messages", () => {
  assert.equal(keepFailureMessage("forbidden"), "Vous n’avez pas accès à cette salle ou à ce site.");
  assert.equal(keepFailureMessage("not-found"), "Ce membre n’est pas disponible dans la salle sélectionnée.");
  assert.equal(keepFailureMessage("organization-inactive"), "Cette salle est en lecture seule tant qu’elle n’est pas active.");
  assert.equal(keepFailureMessage("unavailable"), "Les membres sont temporairement indisponibles. Réessayez dans un instant.");
});
