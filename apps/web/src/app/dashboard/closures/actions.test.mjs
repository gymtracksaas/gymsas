import assert from "node:assert/strict";
import test, { beforeEach } from "node:test";

import { signInForPageRender } from "../../../../test-support/page-render.mjs";

const { createClosureAction, extendClosureAction, loadClosureDetailAction, previewClosureAction, undoClosureAction } = await import("./actions.ts");

const id = (n) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const user = { id: id(10), email: "owner@example.test" };
signInForPageRender(user);
const organization = {
  id: id(1), name: "Atlas Gym", role: "owner", status: "active",
  sites: [{ id: id(2), name: "Centre", timezone: "Africa/Casablanca" }],
  cashPinRequired: false, hasCashPin: false,
};
const KEY = "closure-key-0001";
const previewCandidate = {
  membershipId: id(20), name: "Amina Idrissi", memberCode: 124,
  currentEndDate: "2026-04-30", lostDays: 5, newEndDate: "2026-05-05",
  movedCount: 0, movedStartDate: null, movedEndDate: null, skipReason: null,
};
const candidate = {
  ...previewCandidate, memberId: id(21), firstName: "Amina", phone: "+212612345678",
};
const preview = {
  siteId: id(2), siteName: "Centre", startsOn: "2026-02-10", endsOn: "2026-02-14",
  closureDays: 5, concernedCount: 1, limit: 25, offset: 0, hasMore: false,
  candidates: [previewCandidate],
};
const closure = {
  id: id(30), organizationId: id(1), siteId: id(2), siteName: "Centre",
  startsOn: "2026-02-10", endsOn: "2026-02-14", reason: "Travaux",
  createdAt: "2026-02-01T10:00:00.000Z", createdByAuthUserId: id(10),
};
const detail = {
  closure, closureDays: 5, concernedCount: 1, limit: 25, offset: 0, hasMore: false,
  activeExtensionCount: 0, undoneExtensionCount: 0,
  candidates: [{ ...candidate, alreadyExtended: false, extensionStatus: null, extensionId: null }],
};
const change = {
  membershipId: id(20), extensionId: id(40), memberId: id(21), name: "Amina Idrissi",
  beforeStartDate: "2026-04-30", afterStartDate: "2026-04-30",
  beforeEndDate: "2026-04-30", afterEndDate: "2026-05-05", lostDays: 5,
  periods: [{
    periodId: id(50),
    before: { startsOn: "2026-04-01", endsOnExclusive: "2026-05-01", dueDate: "2026-04-01" },
    after: { startsOn: "2026-04-06", endsOnExclusive: "2026-05-06", dueDate: "2026-04-06" },
  }],
};

const calls = [];
let respond;
beforeEach(() => {
  calls.length = 0;
  globalThis.fetch = async (input, init = {}) => {
    const url = new URL(String(input));
    const method = init.method ?? "GET";
    const headers = new Headers(init.headers);
    calls.push({
      method, pathname: url.pathname, search: url.search, headers,
      body: init.body ? JSON.parse(String(init.body)) : null,
    });
    if (url.pathname === "/v1/me/context") {
      return Response.json({ user, organizations: [organization], platformAdmin: false });
    }
    return respond({ method, pathname: url.pathname });
  };
});
const business = () => calls.filter(({ pathname }) => pathname !== "/v1/me/context");

test("a preview, creation, extension and undo call only their route with the selected gym", async () => {
  respond = () => Response.json(preview);
  assert.deepEqual(await previewClosureAction({ organizationId: id(1), siteId: id(2), startsOn: "2026-02-10", endsOn: "2026-02-14" }), { ok: true, preview });
  assert.equal(business()[0].pathname, "/closures/preview");
  assert.equal(business()[0].search, "?limit=25&offset=0");
  assert.equal(business()[0].method, "POST");
  assert.equal(business()[0].headers.get("x-organization-id"), id(1));
  assert.deepEqual(business()[0].body, { siteId: id(2), startsOn: "2026-02-10", endsOn: "2026-02-14" });

  calls.length = 0;
  respond = () => Response.json(detail, { status: 201 });
  assert.deepEqual(await createClosureAction({ organizationId: id(1), siteId: id(2), startsOn: "2026-02-10", endsOn: "2026-02-14", reason: " Travaux ", key: KEY }), { ok: true, detail });
  assert.equal(business()[0].pathname, "/closures");
  assert.equal(business()[0].method, "POST");
  assert.equal(business()[0].headers.get("idempotency-key"), KEY);
  assert.deepEqual(business()[0].body, { siteId: id(2), startsOn: "2026-02-10", endsOn: "2026-02-14", reason: "Travaux" });

  calls.length = 0;
  const extended = {
    closureId: id(30), extendedCount: 1, alreadyExtended: 0, skippedCount: 0,
    extended: [change], skipped: [], detail,
  };
  respond = () => Response.json(extended);
  assert.deepEqual(await extendClosureAction({ organizationId: id(1), id: id(30), key: KEY, membershipIds: [id(20)] }), { ok: true, result: extended });
  assert.equal(business()[0].pathname, `/closures/${id(30)}/extend`);
  assert.equal(business()[0].method, "POST");
  assert.equal(business()[0].headers.get("idempotency-key"), KEY);
  assert.deepEqual(business()[0].body, { membershipIds: [id(20)] });

  calls.length = 0;
  const undone = { closureId: id(30), restoredCount: 1, skippedCount: 0, restored: [change], skipped: [], detail };
  respond = () => Response.json(undone);
  assert.deepEqual(await undoClosureAction({ organizationId: id(1), id: id(30), key: KEY }), { ok: true, result: undone });
  assert.equal(business()[0].pathname, `/closures/${id(30)}/undo`);
  assert.equal(business()[0].headers.get("idempotency-key"), KEY);

  calls.length = 0;
  respond = () => Response.json(detail);
  assert.deepEqual(await loadClosureDetailAction({ organizationId: id(1), id: id(30) }), { ok: true, detail });
  assert.equal(business()[0].pathname, `/closures/${id(30)}`);
  assert.equal(business()[0].search, "?limit=25&offset=0");
  assert.equal(business()[0].method, "GET");
});

test("preview and detail request one page per call", async () => {
  respond = () => Response.json({ ...preview, limit: 10, offset: 25, hasMore: true });
  assert.equal((await previewClosureAction({
    organizationId: id(1), siteId: id(2), startsOn: "2026-02-10", endsOn: "2026-02-14",
    limit: 10, offset: 25,
  })).ok, true);
  assert.equal(business()[0].search, "?limit=10&offset=25");
  const pagedDetail = { ...detail, limit: 10, offset: 25, hasMore: true };
  calls.length = 0;
  respond = () => Response.json(pagedDetail);
  assert.deepEqual(await loadClosureDetailAction({ organizationId: id(1), id: id(30), limit: 10, offset: 25 }), {
    ok: true, detail: pagedDetail,
  });
  assert.equal(business()[0].search, "?limit=10&offset=25");
});

test("malformed inputs and keys never reach the API", async () => {
  const before = calls.length;
  assert.equal((await previewClosureAction({ organizationId: "x", siteId: id(2), startsOn: "2026-02-10", endsOn: "2026-02-14" })).ok, false);
  assert.equal((await previewClosureAction({ organizationId: id(1), siteId: id(2), startsOn: "2026-02-14", endsOn: "2026-02-10" })).ok, false);
  assert.equal((await previewClosureAction({ organizationId: id(1), siteId: id(2), startsOn: "2026-02-30", endsOn: "2026-03-01" })).ok, false);
  assert.equal((await previewClosureAction({ organizationId: id(1), siteId: id(2), startsOn: "2026-02-10", endsOn: "2026-02-14", limit: 0 })).ok, false);
  assert.equal((await createClosureAction({ organizationId: id(1), siteId: id(2), startsOn: "2026-02-10", endsOn: "2026-02-14", reason: " ", key: KEY })).ok, false);
  assert.equal((await createClosureAction({ organizationId: id(1), siteId: id(2), startsOn: "2026-02-10", endsOn: "2026-02-14", reason: "Travaux", key: "short" })).ok, false);
  assert.equal((await extendClosureAction({ organizationId: id(1), id: "x", key: KEY })).ok, false);
  assert.equal((await extendClosureAction({ organizationId: id(1), id: id(30), key: KEY, membershipIds: [] })).ok, false);
  assert.equal((await extendClosureAction({ organizationId: id(1), id: id(30), key: KEY, membershipIds: [id(20), id(20)] })).ok, false);
  assert.equal((await undoClosureAction({ organizationId: id(1), id: id(30), key: "../not-a-key" })).ok, false);
  assert.equal((await loadClosureDetailAction({ organizationId: id(1), id: "x" })).ok, false);
  assert.equal((await loadClosureDetailAction({ organizationId: id(1), id: id(30), offset: -1 })).ok, false);
  assert.equal(calls.length, before);
});

test("refusals, conflicts and lost answers give distinct French messages", async () => {
  respond = () => Response.json({ code: "FORBIDDEN" }, { status: 403 });
  assert.match((await previewClosureAction({ organizationId: id(1), siteId: id(2), startsOn: "2026-02-10", endsOn: "2026-02-14" })).message, /pas accès/);
  respond = () => Response.json({ code: "ORGANIZATION_NOT_ACTIVE" }, { status: 409 });
  assert.match((await extendClosureAction({ organizationId: id(1), id: id(30), key: KEY })).message, /lecture seule/);
  respond = () => Response.json({ code: "CONFLICT" }, { status: 409 });
  assert.match((await undoClosureAction({ organizationId: id(1), id: id(30), key: KEY })).message, /conflit/);
  respond = () => { throw new TypeError("network"); };
  assert.match((await createClosureAction({ organizationId: id(1), siteId: id(2), startsOn: "2026-02-10", endsOn: "2026-02-14", reason: "Travaux", key: KEY })).message, /résultat est inconnu/);
  respond = () => Response.json({ code: "NOT_FOUND" }, { status: 404 });
  assert.match((await loadClosureDetailAction({ organizationId: id(1), id: id(30) })).message, /n’existe plus/);
});
