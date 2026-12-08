import test from "node:test";
import assert from "node:assert/strict";
import {
  existsSync,
  readFileSync,
} from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const APP_DIR = dirname(fileURLToPath(import.meta.url));

function read(relativePath) {
  return readFileSync(join(APP_DIR, relativePath), "utf8");
}

const HIGH_CARDINALITY_LINKS = [
  ["../components/pagination.tsx", "href={previous}"],
  ["../components/pagination.tsx", "href={next}"],
  ["admin/organizations/_components/organization-directory-table.tsx", "organizationDetailHref"],
  ["admin/organizations/page.tsx", "organizationDirectoryHref"],
  ["admin/applications/page.tsx", "applicationQueueHref"],
  ["dashboard/members/page.tsx", "memberDetailHref"],
  ["dashboard/payments/page.tsx", "/dashboard/memberships/"],
  ["dashboard/deadlines/page.tsx", "/dashboard/memberships/"],
  ["dashboard/plans/page.tsx", "/dashboard/plans/${encodeURIComponent(plan.id)}"],
  ["dashboard/roles/page.tsx", "roleDetailHref"],
  ["dashboard/staff/page.tsx", "dashboard/staff/"],
  ["dashboard/memberships/_components/membership-list.tsx", "workspaceHref"],
];

test("dynamic row and pagination links do not speculatively prefetch server renders", () => {
  for (const [path, marker] of HIGH_CARDINALITY_LINKS) {
    const source = read(path);
    const anchors = [...source.matchAll(/<Link[\s\S]*?>/g)].map((match) => match[0]);
    const dynamic = anchors.filter((anchor) => anchor.includes(marker));
    assert.ok(dynamic.length > 0, `${path} must keep its ${marker} links`);
    for (const anchor of dynamic) {
      assert.match(anchor, /prefetch=\{false\}/, `${path} must disable prefetch on ${marker}`);
    }
  }
});

test("payment, deadline, site and form routes have local loading states", () => {
  for (const [segment, skeleton] of [
    ["dashboard/deadlines", "OperationalListSkeleton"],
    ["dashboard/payments", "OperationalListSkeleton"],
    ["dashboard/sites", "OperationalListSkeleton"],
    ["admin/organizations/new", "FormFieldsSkeleton"],
  ]) {
    assert.ok(read(`${segment}/loading.tsx`).includes(skeleton), `${segment} uses its route geometry`);
  }
});

test("intercepted form routes keep loading inside the form dialog", () => {
  const slot = "dashboard/@formDialog";
  assert.equal(existsSync(join(APP_DIR, slot, "loading.tsx")), false);
  assert.equal(existsSync(join(APP_DIR, slot, "[...dismiss]/loading.tsx")), false);

  for (const segment of [
    "(.)members/[memberId]/edit",
    "(.)memberships/[membershipId]/edit",
    "(.)memberships/new",
    "(.)plans/[planId]/edit",
    "(.)plans/new",
    "(.)roles/new",
  ]) {
    assert.equal(existsSync(join(APP_DIR, slot, segment, "loading.tsx")), false);
    assert.match(read(`${slot}/${segment}/page.tsx`), /<DashboardFormDialog\b/);
  }
});

test("directories stop pagination before the maximum accepted offset", () => {
  for (const segment of ["members", "roles", "staff"]) {
    const source = read(`dashboard/${segment}/page.tsx`);
    assert.match(source, /offset > MAX_OFFSET/);
    assert.match(source, /hasMore && offset <= MAX_OFFSET - LIMIT/);
  }
});
