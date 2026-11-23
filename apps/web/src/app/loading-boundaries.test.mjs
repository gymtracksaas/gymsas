import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const APP_DIR = dirname(fileURLToPath(import.meta.url));

function read(relativePath) {
  return readFileSync(join(APP_DIR, relativePath), "utf8");
}

const LOADING_BOUNDARIES = [
  ["admin/organizations/loading.tsx", "AdminQueueSkeleton", "Loading organizations"],
  ["admin/organizations/[organizationId]/loading.tsx", "AdminDetailSkeleton", "Loading the organization workspace"],
  ["dashboard/loading.tsx", "WorkspaceLoading", "Loading dashboard"],
  ["dashboard/members/loading.tsx", "ListPageSkeleton", "Loading members"],
  ["dashboard/members/[memberId]/loading.tsx", "DetailPageSkeleton", "Loading the member"],
  ["dashboard/members/[memberId]/edit/loading.tsx", "FormPageSkeleton", "Loading the member form"],
  ["dashboard/members/new/loading.tsx", "FormPageSkeleton", "Loading the new member form"],
  ["dashboard/staff/loading.tsx", "ListPageSkeleton", "Loading staff"],
  ["dashboard/staff/[staffMembershipId]/loading.tsx", "DetailPageSkeleton", "Loading the staff member"],
];

test("every heavy Admin and dashboard route has an immediate loading skeleton", () => {
  for (const [path, component, label] of LOADING_BOUNDARIES) {
    assert.equal(existsSync(join(APP_DIR, path)), true, `${path} must exist`);
    const source = read(path);
    assert.match(source, new RegExp(`\\b${component}\\b`), `${path} must reuse the shared skeleton`);
    assert.match(source, new RegExp(`"${label}"`), `${path} must announce what is loading`);
  }
});

const PREFETCHED_LINKS = [
  ["admin/organizations/_components/organization-directory-table.tsx", "organizationDetailHref"],
  ["admin/organizations/page.tsx", "organizationDirectoryHref"],
  ["admin/applications/page.tsx", "applicationQueueHref"],
  ["dashboard/members/page.tsx", "dashboard/members/"],
  ["dashboard/staff/page.tsx", "dashboard/staff/"],
  ["dashboard/memberships/_components/membership-list.tsx", "workspaceHref"],
];

test("dynamic row and pagination links do not speculatively prefetch server renders", () => {
  for (const [path, marker] of PREFETCHED_LINKS) {
    const source = read(path);
    const anchors = [...source.matchAll(/<Link[\s\S]*?>/g)].map((match) => match[0]);
    const dynamic = anchors.filter((anchor) => anchor.includes(marker));
    assert.ok(dynamic.length > 0, `${path} must keep its ${marker} links`);
    for (const anchor of dynamic) {
      assert.match(anchor, /prefetch=\{false\}/, `${path} must disable prefetch on ${marker}`);
    }
  }
});
