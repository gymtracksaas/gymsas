import assert from "node:assert/strict";
import test from "node:test";
import module from "node:module";
import { pathToFileURL } from "node:url";
import { existsSync } from "node:fs";
import { resolve as resolvePath } from "node:path";

const requester = "export const createCustomerApiRequester = () => (request) => globalThis.memberSearchApi(request);";
const hooks = module.registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier === "server-only") {
      return { url: "data:text/javascript,", format: "module", shortCircuit: true };
    }
    if (specifier === "@/lib/api/customer-api") {
      return { url: `data:text/javascript,${encodeURIComponent(requester)}`, format: "module", shortCircuit: true };
    }
    if (specifier.startsWith("@/")) {
      const base = resolvePath(process.cwd(), "src", specifier.slice(2));
      for (const ext of [".ts", ".tsx", ".mjs", ".js"]) {
        if (existsSync(base + ext)) return nextResolve(pathToFileURL(base + ext).href, context);
      }
    }
    if ((specifier.startsWith("./") || specifier.startsWith("../")) && !/\.[a-z]+$/i.test(specifier)) {
      const base = resolvePath(context.parentURL ? new URL(".", context.parentURL).pathname : process.cwd(), specifier);
      for (const ext of [".ts", ".tsx", ".mjs", ".js"]) {
        if (existsSync(base + ext)) return nextResolve(pathToFileURL(base + ext).href, context);
      }
    }
    return nextResolve(specifier, context);
  },
});

let POST;
let parseMemberSearchAnswer;
try {
  ({ POST } = await import("./route.ts"));
  ({ parseMemberSearchAnswer } = await import("../_lib/member-search-result.ts"));
} finally {
  hooks.deregister();
}

const ORGANIZATION = "00000000-0000-4000-8000-000000000011";
const SITE = "00000000-0000-4000-8000-000000000021";
const MEMBERSHIP = "00000000-0000-4000-8000-000000000031";

const owner = {
  id: ORGANIZATION,
  name: "Atlas Gym",
  role: "owner",
  status: "active",
  cashPinRequired: false,
  hasCashPin: false,
  sites: [{ id: SITE, name: "Centre", timezone: "Africa/Casablanca" }],
};

function found(overrides = {}) {
  return {
    id: "00000000-0000-4000-8000-000000000090",
    organizationId: ORGANIZATION,
    siteId: SITE,
    memberCode: "190",
    memberNumber: null,
    fullName: "Salma Alami",
    firstName: "Salma",
    lastName: "Alami",
    phone: "+212612345678",
    email: "salma@example.test",
    status: "active",
    photoVersion: null,
    archivedAt: null,
    createdAt: "2026-01-01T00:00:00Z",
    updatedAt: "2026-01-01T00:00:00Z",
    matchReason: "phone",
    ...overrides,
  };
}

const paid = {
  membershipId: MEMBERSHIP,
  membershipStatus: "active",
  membershipStartDate: "2026-01-01",
  membershipEndDate: "2027-01-01",
  membershipEnded: false,
  payment: "paid",
  imported: false,
  dueMembershipId: null,
  duePeriodId: null,
  dueAmountMinor: null,
};

async function search({ organization = owner, items = [found()], hasMore = false, failure, query = " 0612 ", archived } = {}) {
  const requests = [];
  globalThis.memberSearchApi = async (request) => {
    requests.push(request);
    if (failure) return { ok: false, failure };
    return { ok: true, organization, data: request.validateResponse({ items, limit: 10, offset: 0, hasMore }) };
  };
  try {
    const response = await POST(new Request("http://localhost/dashboard/member-search", {
      method: "POST",
      body: JSON.stringify({ organizationId: ORGANIZATION, query, archived }),
    }));
    return { answer: await response.json(), requests, response };
  } finally {
    delete globalThis.memberSearchApi;
  }
}

test("one search makes one bounded request and its answer is never stored", async () => {
  const { answer, requests, response } = await search();
  assert.equal(requests.length, 1);
  assert.equal(requests[0].path, "/members?limit=10&offset=0&include=search&q=0612");
  assert.equal(requests[0].organizationId, ORGANIZATION);
  assert.equal(requests[0].authorizeOrganization(owner), true);
  assert.equal(requests[0].authorizeOrganization({ ...owner, role: "custom", permissions: [] }), false);
  assert.equal(response.headers.get("cache-control"), "private, no-store");
  assert.equal(answer.ok, true);
});

test("the browser receives only what a result shows", async () => {
  const { answer } = await search({ items: [found({ membershipSummary: paid })], hasMore: true });
  assert.deepEqual(answer, {
    ok: true,
    items: [{
      member: {
        id: found().id, siteId: SITE, fullName: "Salma Alami", firstName: "Salma", lastName: "Alami", memberCode: "190", memberNumber: null,
        phone: "+212612345678", status: "active", archivedAt: null,
      },
      siteName: "Centre",
      matchReason: "phone",
      membershipSummary: paid,
      canMessage: true,
      canEditPhone: true,
      canAddMembership: true,
    }],
    hasMore: true,
    newMemberForm: "register",
  });
  assert.deepEqual(parseMemberSearchAnswer(answer), answer);
});

test("a person without membership rights gets no payment, message or membership action", async () => {
  const organization = { ...owner, role: "custom", permissions: ["members.read"] };
  const { answer } = await search({ organization });
  const [item] = answer.items;
  assert.equal(Object.hasOwn(item, "membershipSummary"), false);
  assert.deepEqual([item.canMessage, item.canEditPhone, item.canAddMembership, answer.newMemberForm], [false, false, false, null]);
});

test("a suspended gym and an inactive member offer no change", async () => {
  const suspended = await search({ organization: { ...owner, status: "suspended" }, items: [found({ membershipSummary: paid })] });
  const [item] = suspended.answer.items;
  assert.deepEqual([item.canMessage, item.canEditPhone, item.canAddMembership, suspended.answer.newMemberForm], [false, false, false, null]);
  const inactive = await search({ items: [found({ status: "inactive", membershipSummary: null })] });
  assert.equal(inactive.answer.items[0].canAddMembership, false);
});

test("the archives are searched only on request and offer no message, membership or new member", async () => {
  const archivedAt = "2026-12-28T13:00:00.000Z";
  const { answer, requests } = await search({ archived: true, items: [found({ archivedAt, membershipSummary: paid })] });
  assert.equal(requests.length, 1);
  assert.equal(requests[0].path, "/members?limit=10&offset=0&include=search&q=0612&archived=true");
  const [item] = answer.items;
  assert.equal(item.member.archivedAt, archivedAt);
  assert.deepEqual([item.canMessage, item.canEditPhone, item.canAddMembership, answer.newMemberForm], [false, true, false, null]);
  assert.deepEqual(parseMemberSearchAnswer(answer), answer);
  const refused = await search({ archived: "yes" });
  assert.deepEqual([refused.answer.ok, refused.requests.length], [false, 0]);
});

test("a result without a known reason or of another gym is refused", async () => {
  await assert.rejects(search({ items: [found({ matchReason: undefined })] }));
  await assert.rejects(search({ items: [found({ organizationId: SITE })] }));
});

test("an API failure becomes a readable message", async () => {
  const { answer } = await search({ failure: { kind: "unavailable" } });
  assert.equal(answer.ok, false);
  assert.ok(answer.message.length > 0);
});

test("an incomplete search is refused before any request", async () => {
  for (const query of ["", "   ", "x".repeat(101), 5]) {
    const { answer, requests } = await search({ query });
    assert.equal(answer.ok, false);
    assert.equal(requests.length, 0);
  }
});

test("a cancelled search answers 499", async () => {
  const controller = new AbortController();
  controller.abort();
  const before = await POST(new Request("http://localhost/api", { method: "POST", body: "{}", signal: controller.signal }));
  assert.equal(before.status, 499);
  const during = new AbortController();
  const body = new ReadableStream({
    pull(stream) {
      during.abort();
      stream.error(new DOMException("aborted", "AbortError"));
    },
  });
  const response = await POST(new Request("http://localhost/api", { method: "POST", body, signal: during.signal, duplex: "half" }));
  assert.equal(response.status, 499);
});
