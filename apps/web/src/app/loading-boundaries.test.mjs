import test from "node:test";
import assert from "node:assert/strict";
import {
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
  ["admin/organizations/_components/organization-directory-table.tsx", "organizationDetailHref"],
  ["admin/organizations/page.tsx", "organizationDirectoryHref"],
  ["admin/applications/page.tsx", "applicationQueueHref"],
  ["admin/_components/admin-navigation.tsx", "href={destination.href}"],
  ["admin/_components/admin-breadcrumbs.tsx", "href={item.href}"],
  ["admin/_components/admin-shell.tsx", "href={SWITCH_WORKSPACE_PATH}"],
  ["admin/_components/admin-shell.tsx", "href={ADMIN_LANDING_PATH}"],
  ["dashboard/_components/sidebar-panel.tsx", "href={item.href}"],
  ["dashboard/_components/workspace-shell.tsx", "href={item.href}"],
  ["dashboard/_components/overview/quick-access-tile.tsx", "href={href}"],
  ["dashboard/members/page.tsx", "memberDetailHref"],
  ["dashboard/payments/page.tsx", "/dashboard/memberships/"],
  ["dashboard/deadlines/page.tsx", "/dashboard/memberships/"],
  ["dashboard/plans/page.tsx", "/dashboard/plans/${encodeURIComponent(plan.id)}"],
  ["dashboard/roles/page.tsx", "roleDetailHref"],
  ["dashboard/staff/page.tsx", "dashboard/staff/"],
  ["dashboard/memberships/_components/membership-list.tsx", "workspaceHref"],
  ["select-organization/page.tsx", "href={option.href}"],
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
    ["dashboard/@formDialog", "DashboardFormDialog"],
    ["admin/organizations/new", "FormFieldsSkeleton"],
  ]) {
    assert.ok(read(`${segment}/loading.tsx`).includes(skeleton), `${segment} uses its route geometry`);
  }
});

test("directories stop pagination before the maximum accepted offset", () => {
  for (const segment of ["members", "roles", "staff"]) {
    const source = read(`dashboard/${segment}/page.tsx`);
    assert.match(source, /offset > MAX_OFFSET/);
    assert.match(source, /hasMore && offset <= MAX_OFFSET - LIMIT/);
  }
});
