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
  ["../components/actions.tsx", "href={href}"],
  ["../components/page-header.tsx", "href={href}"],
  ["dashboard/_components/record-ui.tsx", "href={href}"],
  ["admin/organizations/_components/organization-directory-table.tsx", "organizationDetailHref"],
  ["admin/organizations/page.tsx", "organizationDirectoryHref"],
  ["admin/applications/page.tsx", "applicationQueueHref"],
  ["admin/_components/admin-shell.tsx", "href={SWITCH_WORKSPACE_PATH}"],
  ["admin/_components/admin-shell.tsx", "href={ADMIN_LANDING_PATH}"],
  ["dashboard/members/page.tsx", "memberDetailHref"],
  ["dashboard/payments/page.tsx", "/dashboard/memberships/"],
  ["dashboard/deadlines/page.tsx", "/dashboard/memberships/"],
  ["dashboard/deadlines/checkout-dialog.tsx", 'href="/dashboard"'],
  ["dashboard/plans/page.tsx", "/dashboard/plans/${encodeURIComponent(plan.id)}"],
  ["dashboard/history/page.tsx", "href={link.href}"],
  ["dashboard/report/list/page.tsx", "/dashboard/members/"],
  ["dashboard/roles/page.tsx", "roleDetailHref"],
  ["dashboard/staff/page.tsx", "staffDetailHref("],
  ["dashboard/memberships/_components/membership-list.tsx", "workspaceHref"],
  ["select-organization/page.tsx", "href={option.href}"],
];

test("dynamic row and pagination links do not speculatively prefetch server renders", () => {
  for (const [path, marker] of HIGH_CARDINALITY_LINKS) {
    const source = read(path);
    const anchors = [...source.matchAll(/<(?:Record|Workspace)?Link[\s\S]*?>/g)].map((match) => match[0]);
    const dynamic = anchors.filter((anchor) => anchor.includes(marker));
    assert.ok(dynamic.length > 0, `${path} must keep its ${marker} links`);
    for (const anchor of dynamic.filter((match) => !match.startsWith("<RecordLink"))) {
      assert.match(anchor, /prefetch=\{false\}/, `${path} must disable prefetch on ${marker}`);
    }
  }
});

test("primary navigation never prefetches so clicks always show the route loading state", () => {
  for (const path of [
    "dashboard/_components/sidebar-panel.tsx",
    "dashboard/_components/account-menu.tsx",
    "dashboard/_components/overview/quick-access-tile.tsx",
    "admin/_components/admin-navigation.tsx",
  ]) {
    const source = read(path);
    const anchors = [...source.matchAll(/<Link\b[\s\S]*?>/g)].map((match) => match[0]);
    assert.ok(anchors.length > 0, `${path} keeps its navigation links`);
    for (const anchor of anchors) {
      assert.match(anchor, /prefetch=\{false\}/, `${path} must disable prefetch on navigation links`);
    }
  }
});

test("payment, deadline, site and form routes have local loading states", () => {
  for (const [segment, skeleton] of [
    ["dashboard/deadlines", "OperationalListSkeleton"],
    ["dashboard/history", "OperationalListSkeleton"],
    ["dashboard/report", "OperationalListSkeleton"],
    ["dashboard/report/list", "OperationalListSkeleton"],
    ["dashboard/messages", "OperationalListSkeleton"],
    ["dashboard/payments", "OperationalListSkeleton"],
    ["dashboard/promotions", "OperationalListSkeleton"],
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
    "(.)members/[memberId]",
    "(.)members/[memberId]/edit",
    "(.)members/register",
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
