/**
 * Member Server Actions: an unresolved write must never be dispatched twice.
 *
 * These tests drive the REAL `createMemberAction` and `updateMemberAction`
 * from `./actions.ts`, through the REAL customer API adapter, and only stub
 * the three edges the Next.js runtime owns:
 *
 *   - `next/cache` and `next/navigation` record the revalidation and the
 *     redirect instead of performing them;
 *   - `./auth.ts` returns a verified identity instead of reading a session.
 *
 * The API answers come from a controlled `fetch`, so the transport's own
 * classification is exercised: a 5xx on a dispatched POST/PATCH is an
 * uncertain mutation, a 4xx is a definite refusal, and a 200 whose body does
 * not satisfy the member validator is an uncertain mutation too.
 *
 * ## Why this file installs a module loader
 *
 * `actions.ts` imports `next/cache`, `next/navigation` and the `@/lib/...`
 * alias, so a plain `node --test` import cannot resolve it as-is. The loader
 * maps exactly those specifiers and nothing else; every line of the code under
 * test - the actions, the member contracts and the customer API adapter - is
 * the real source.
 */

import module from "node:module";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import test, { after, beforeEach } from "node:test";
import assert from "node:assert/strict";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const CUSTOMER_API_PATH = pathToFileURL(path.join(HERE, "../../../lib/api/customer-api.ts")).href;
const API_LIBRARY_PATH = pathToFileURL(path.join(HERE, "../../../lib/api/")).href;

const NEXT_CACHE_STUB = `
export function revalidatePath(path, type) {
  globalThis.__memberActionsProbe.revalidated.push({ path, type });
}
`;

const NEXT_NAVIGATION_STUB = `
export function redirect(url) {
  globalThis.__memberActionsProbe.redirects.push(url);
  const error = new Error("NEXT_REDIRECT:" + url);
  error.digest = "NEXT_REDIRECT;replace;" + url + ";303;";
  throw error;
}
`;

const API_AUTH_STUB = `
export async function getRequestAuth() {
  return globalThis.__memberActionsProbe.auth;
}
`;

const probe = {
  auth: { user: { id: "00000000-0000-4000-8000-000000000010", email: "staff@example.test" }, accessToken: "verified-token" },
  revalidated: [],
  redirects: [],
};
globalThis.__memberActionsProbe = probe;

module.registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier === "next/cache") return { url: "test-stub:next-cache", shortCircuit: true };
    if (specifier === "next/navigation") return { url: "test-stub:next-navigation", shortCircuit: true };
    if (specifier === "@/lib/api/customer-api") return { url: CUSTOMER_API_PATH, shortCircuit: true };
    // The adapter resolves the request-scoped session lazily; only that edge
    // is replaced, the adapter itself is the real implementation.
    if (specifier === "./auth.ts" && context.parentURL?.startsWith(API_LIBRARY_PATH)) {
      return { url: "test-stub:api-auth", shortCircuit: true };
    }
    // The bundler resolves the extensionless import; Node needs the file.
    if (specifier === "./contracts") return nextResolve("./contracts.ts", context);
    if (specifier === "./register-contract") return nextResolve("./register-contract.ts", context);
    return nextResolve(specifier, context);
  },
  load(url, context, nextLoad) {
    if (url === "test-stub:next-cache") {
      return { format: "module", source: NEXT_CACHE_STUB, shortCircuit: true };
    }
    if (url === "test-stub:next-navigation") {
      return { format: "module", source: NEXT_NAVIGATION_STUB, shortCircuit: true };
    }
    if (url === "test-stub:api-auth") {
      return { format: "module", source: API_AUTH_STUB, shortCircuit: true };
    }
    return nextLoad(url, context);
  },
});

const { assignCoverageBatchAction, confirmReminderAction, createMemberAction, moveMemberAction, previewCoverageBatchAction, setMemberArchivedAction, updateMemberAction, updateMemberPhoneAction } = await import("./actions.ts");

const API_URL = "https://api.example.test";
process.env.NEXT_PUBLIC_API_URL = API_URL;

const id = (n) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const ORGANIZATION_ID = id(1);
const SITE_ID = id(2);
const MEMBER_ID = id(3);

const member = {
  id: MEMBER_ID,
  organizationId: ORGANIZATION_ID,
  siteId: SITE_ID,
  fullName: "Ranya Idrissi",
  firstName: "Ranya",
  lastName: "Idrissi",
  phone: null,
  email: null,
  status: "active",
  createdAt: "2026-10-01T00:00:00.000Z",
  updatedAt: "2026-10-01T00:00:00.000Z",
};

/** Every outbound call the transport made, in order. */
const calls = [];
let respond = () => {
  throw new Error("no API answer configured");
};

const realFetch = globalThis.fetch;
globalThis.fetch = async (url, init = {}) => {
  const method = (init.method ?? "GET").toUpperCase();
  const target = String(url);
  calls.push({ method, url: target, body: init.body, headers: init.headers });
  return respond({ method, url: target, body: init.body });
};

beforeEach(() => {
  calls.length = 0;
  probe.revalidated = [];
  probe.redirects = [];
  respond = () => Response.json(member);
});

function serverError() {
  return Response.json(
    { statusCode: 500, error: "Internal Server Error", code: "INTERNAL_ERROR", message: "boom" },
    { status: 500 },
  );
}

function clientError(status, code) {
  return Response.json(
    { statusCode: status, error: "Bad Request", code, message: "refused" },
    { status },
  );
}

/** Writes are counted per method: a read-back never satisfies a write count. */
function writes(method) {
  return calls.filter((call) => call.method === method);
}

function createForm(overrides = {}) {
  const form = new FormData();
  form.set("organizationId", ORGANIZATION_ID);
  form.set("siteId", SITE_ID);
  form.set("fullName", "Ranya Idrissi");
  form.set("status", "active");
  for (const [key, value] of Object.entries(overrides)) form.set(key, value);
  return form;
}

function updateForm(overrides = {}) {
  return createForm({ memberId: MEMBER_ID, ...overrides });
}

/** Run an action that is expected to redirect and return the destination. */
async function captureRedirect(run) {
  try {
    await run();
  } catch (error) {
    assert.match(error.message, /^NEXT_REDIRECT:/, `unexpected failure: ${error.message}`);
    return error.message.slice("NEXT_REDIRECT:".length);
  }
  assert.fail("the action did not redirect");
}

test("a creation the API could not confirm is dispatched once and never again", async () => {
  respond = ({ method }) => {
    if (method === "POST") return serverError();
    return Response.json(member);
  };

  const first = await createMemberAction({ message: null }, createForm());
  const second = await createMemberAction(first, createForm());

  assert.equal(writes("POST").length, 1, "the unresolved creation is dispatched once, not twice");
  assert.equal(calls.length, 1, "the API-authoritative creation makes no pre-write context call");
  assert.equal(first.outcomeUnknown, true, "the dispatched write is reported as unresolved");
  assert.match(first.message, /pas pu confirmer/);
  assert.doesNotMatch(
    first.message,
    /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i,
    "an unresolved creation claims no member id",
  );
  assert.deepEqual(second, first, "the unresolved state is returned unchanged");
  assert.deepEqual(probe.redirects, [], "an unresolved write never redirects");
  assert.deepEqual(probe.revalidated, [], "an unresolved write never revalidates");
});

test("an update the API could not confirm dispatches one PATCH and never again", async () => {
  respond = ({ method }) => {
    if (method === "PATCH") return serverError();
    return Response.json(member);
  };

  const first = await updateMemberAction({ message: null }, updateForm());
  const second = await updateMemberAction(first, updateForm());

  assert.equal(writes("PATCH").length, 1, "the unresolved update is dispatched once, not twice");
  assert.equal(first.outcomeUnknown, true, "the dispatched write is reported as unresolved");
  assert.match(first.message, /pas pu confirmer/);
  assert.equal(writes("GET").length, 0, "the API-authoritative update makes no pre-write read or context call");
  assert.equal(calls.length, 1, "exactly one scoped PATCH leaves the server");
  assert.deepEqual(second, first, "the unresolved state is returned unchanged");
  assert.deepEqual(probe.redirects, [], "an unresolved write never redirects");
  assert.deepEqual(probe.revalidated, [], "an unresolved write never revalidates");
});

test("a rejected creation can be corrected and submitted again", async () => {
  let attempts = 0;
  respond = ({ method }) => {
    if (method === "POST") {
      attempts += 1;
      return attempts === 1 ? clientError(400, "VALIDATION_FAILED") : Response.json(member);
    }
    return Response.json(member);
  };

  const rejected = await createMemberAction({ message: null }, createForm());
  assert.equal(rejected.outcomeUnknown, undefined, "a definite rejection is not an unresolved write");
  assert.equal(rejected.message, "Vérifiez les informations du membre, puis réessayez.");
  assert.equal(writes("POST").length, 1);
  assert.deepEqual(probe.redirects, []);

  const destination = await captureRedirect(() =>
    createMemberAction(rejected, createForm({ fullName: "Rania Idrissi" })),
  );
  assert.equal(destination, `/dashboard/members/${MEMBER_ID}?organization=${ORGANIZATION_ID}`);
  assert.equal(writes("POST").length, 2, "a definite rejection may be corrected and submitted again");
});

test("a rejected update can be corrected and submitted again", async () => {
  let patches = 0;
  respond = ({ method }) => {
    if (method === "PATCH") {
      patches += 1;
      return patches === 1 ? clientError(400, "VALIDATION_FAILED") : Response.json(member);
    }
    return Response.json(member);
  };

  const rejected = await updateMemberAction({ message: null }, updateForm());
  assert.equal(rejected.outcomeUnknown, undefined, "a definite rejection is not an unresolved write");
  assert.equal(rejected.message, "Vérifiez les informations du membre, puis réessayez.");
  assert.equal(writes("PATCH").length, 1);

  const destination = await captureRedirect(() => updateMemberAction(rejected, updateForm({ status: "inactive" })));
  assert.equal(destination, `/dashboard/members/${MEMBER_ID}?organization=${ORGANIZATION_ID}`);
  assert.equal(writes("PATCH").length, 2, "a definite rejection may be corrected and submitted again");
});

for (const [method, action, form] of [
  ["POST", createMemberAction, createForm],
  ["PATCH", updateMemberAction, updateForm],
]) {
  test(`${method} is one scoped write whose API refusals stay definite and correctable`, async () => {
    for (const [status, code, message] of [
      [403, "FORBIDDEN", "Vous n’avez pas accès à cette salle ou à ce site."],
      [404, "NOT_FOUND", method === "PATCH" ? "Ce membre n’est plus accessible depuis vos sites. Rien n’a été enregistré." : "Ce membre n’est pas disponible dans la salle sélectionnée."],
      [409, "ORGANIZATION_NOT_ACTIVE", "Cette salle est en lecture seule tant qu’elle n’est pas active."],
      [401, "UNAUTHENTICATED", "Votre session est terminée. Reconnectez-vous."],
    ]) {
      calls.length = 0;
      respond = ({ method: requestMethod }) => requestMethod === method ? clientError(status, code) : serverError();
      const state = await action({ message: null }, form());
      assert.equal(state.outcomeUnknown, undefined, `${code} is not an unresolved write`);
      assert.equal(state.message, message);
      assert.deepEqual(calls.map(({ method: requestMethod }) => requestMethod), [method], `${code}: one ${method}, no read or context`);
      assert.deepEqual(probe.redirects, []);
      assert.deepEqual(probe.revalidated, []);
    }
  });

  test(`${method} reports an outage during the save as unconfirmed, never as unavailable`, async () => {
    respond = () => { throw new TypeError("fetch failed"); };
    const state = await action({ message: null }, form());
    assert.equal(state.outcomeUnknown, true);
    assert.match(state.message, /pas pu confirmer/);
    assert.doesNotMatch(state.message, /indisponible/);
    assert.deepEqual(await action(state, form()), state);
    assert.deepEqual(calls.map(({ method: requestMethod }) => requestMethod), [method], "the save is dispatched once");
  });
}

test("a forged member or organization id is refused before dispatch", async () => {
  const forgedMember = await updateMemberAction({ message: null }, updateForm({ memberId: "../staff" }));
  const forgedOrganization = await updateMemberAction({ message: null }, updateForm({ organizationId: "not-a-uuid" }));
  assert.equal(writes("PATCH").length, 0);
  assert.notEqual(forgedMember.message, null);
  assert.notEqual(forgedOrganization.message, null);
});

test("an incomplete form dispatches no write at all", async () => {
  const create = await createMemberAction({ message: null }, createForm({ fullName: "   " }));
  assert.equal(create.message, "Saisissez un nom complet, puis choisissez un site.");
  assert.equal(writes("POST").length, 0);
  assert.equal(calls.length, 0, "not even the context is read");

  const update = await updateMemberAction({ message: null }, updateForm({ fullName: "   " }));
  assert.equal(update.message, "Saisissez un nom complet valide.");
  assert.equal(writes("PATCH").length, 0);
  assert.equal(calls.length, 0, "not even the context is read");

  const withoutMember = await updateMemberAction({ message: null }, createForm());
  assert.equal(withoutMember.message, "Saisissez des informations de membre valides.");
  assert.equal(writes("PATCH").length, 0);
  assert.equal(calls.length, 0, "not even the context is read");
});

test("a forbidden write stays a definite refusal, distinct from an unknown outcome", async () => {
  respond = ({ method }) => {
    if (method === "POST") return clientError(403, "FORBIDDEN");
    return Response.json(member);
  };

  const state = await createMemberAction({ message: null }, createForm());
  assert.equal(state.outcomeUnknown, undefined, "a refusal is not an unresolved write");
  assert.equal(state.message, "Vous n’avez pas accès à cette salle ou à ce site.");
  assert.equal(writes("POST").length, 1);
  assert.deepEqual(probe.redirects, [], "a refusal never redirects");
  assert.deepEqual(probe.revalidated, [], "a refusal never revalidates");
});

test("a response the member contract rejects is an unresolved write, not a success", async () => {
  respond = ({ method }) => {
    if (method === "POST") return Response.json({ ...member, id: "not-a-member-id" });
    return Response.json(member);
  };

  const state = await createMemberAction({ message: null }, createForm());
  assert.equal(state.outcomeUnknown, true, "a malformed post-dispatch answer is unresolved");
  assert.match(state.message, /pas pu confirmer/);
  assert.equal(writes("POST").length, 1);
  assert.deepEqual(probe.redirects, [], "an unresolved write never redirects");
  assert.deepEqual(probe.revalidated, [], "an unresolved write never revalidates");
});

test("a confirmed creation keeps the scoped redirect and revalidation", async () => {
  respond = () => Response.json(member);

  const destination = await captureRedirect(() => createMemberAction({ message: null }, createForm()));
  assert.equal(destination, `/dashboard/members/${MEMBER_ID}?organization=${ORGANIZATION_ID}`);
  assert.equal(writes("POST").length, 1);
  assert.deepEqual(
    probe.revalidated.map((entry) => entry.path),
    ["/dashboard", "/dashboard/members"],
  );
});

const ATTEMPT_KEY = id(44);
const duplicate = { id: id(51), memberCode: "124", fullName: "Karim Idrissi", firstName: "Karim", lastName: "Idrissi", siteId: SITE_ID, siteName: "Centre", samePhone: true, sameName: false };

test("a possible duplicate is shown before any creation and the confirmed save keeps the key", async () => {
  respond = () => Response.json({ possibleDuplicates: [duplicate] });
  const warned = await createMemberAction({ message: null }, createForm({ idempotencyKey: ATTEMPT_KEY }));
  assert.deepEqual(warned, { message: null, possibleDuplicates: [duplicate] });
  assert.deepEqual(probe.revalidated, []);
  assert.deepEqual(probe.redirects, []);

  respond = () => Response.json(member, { status: 201 });
  await captureRedirect(() => createMemberAction(warned, createForm({ idempotencyKey: ATTEMPT_KEY, confirmedDuplicateIds: duplicate.id })));
  assert.deepEqual(writes("POST").map((call) => JSON.parse(call.body).confirmedDuplicateIds), [[], [duplicate.id]]);
  assert.deepEqual(writes("POST").map((call) => call.headers["idempotency-key"]), [ATTEMPT_KEY, ATTEMPT_KEY]);
});

test("a retry after a lost answer sends the same key and opens the member already created", async () => {
  respond = serverError;
  const form = createForm({ idempotencyKey: ATTEMPT_KEY });
  const lost = await createMemberAction({ message: null }, form);
  assert.equal(lost.outcomeUnknown, true);

  respond = () => clientError(403, "FORBIDDEN");
  const refused = await createMemberAction(lost, form);
  assert.equal(refused.outcomeUnknown, true, "a refused retry does not prove that nothing was saved");
  assert.match(refused.message, /pas accès.*pas pu confirmer/);

  respond = () => Response.json(member);
  assert.match(await captureRedirect(() => createMemberAction(refused, form)), new RegExp(MEMBER_ID));
  const [first, ...retries] = writes("POST");
  assert.equal(retries.length, 2);
  for (const retry of retries) {
    assert.equal(retry.body, first.body);
    assert.equal(retry.headers["idempotency-key"], ATTEMPT_KEY);
  }
});

test("a malformed key or confirmation never reaches the API", async () => {
  for (const bad of [{ idempotencyKey: "short" }, { confirmedDuplicateIds: "124" }]) {
    assert.notEqual((await createMemberAction({ message: null }, createForm(bad))).message, null);
  }
  assert.equal(calls.length, 0);
});

test("a confirmed update keeps the scoped redirect and revalidation", async () => {
  respond = () => Response.json(member);

  const destination = await captureRedirect(() => updateMemberAction({ message: null }, updateForm()));
  assert.equal(destination, `/dashboard/members/${MEMBER_ID}?organization=${ORGANIZATION_ID}`);
  assert.equal(writes("PATCH").length, 1);
  assert.deepEqual(
    probe.revalidated.map((entry) => entry.path),
    ["/dashboard", "/dashboard/members", `/dashboard/members/${MEMBER_ID}`],
  );
});

test("a confirmed popup update leaves the refresh to the page behind the popup", async () => {
  respond = () => Response.json(member);
  assert.deepEqual(await updateMemberAction({ message: null }, updateForm({ inDialog: "true" })), {
    message: null,
    savedHref: `/dashboard/members/${MEMBER_ID}?organization=${ORGANIZATION_ID}`,
  });
  assert.equal(writes("PATCH").length, 1);
  assert.deepEqual(probe.revalidated, []);
});

after(() => {
  globalThis.fetch = realFetch;
});

for (const [code, guidance] of [
  ["INVALID_MEMBER_PHONE", /06 12 34 56 78 ou \+212 6 12 34 56 78, ou un numéro étranger/],
  ["INVALID_MEMBER_EMAIL", /adresse e-mail valide/],
]) {
  for (const [method, action, form] of [
    ["POST", createMemberAction, createForm],
    ["PATCH", updateMemberAction, updateForm],
  ]) {
    test(`${method} preserves safe ${code} guidance and permits correction`, async () => {
      let rejected = false;
      respond = ({ method: requestMethod }) => {
        if (requestMethod === method && !rejected) {
          rejected = true;
          return Response.json({ code, message: "private submitted contact must not reach UI" }, { status: 400 });
        }
        return Response.json(member);
      };
      const state = await action({ message: null }, form());
      assert.match(state.message, guidance);
      assert.doesNotMatch(state.message, /private submitted contact/);
      assert.equal(state.outcomeUnknown, undefined);
      assert.equal(writes(method).length, 1);
      await captureRedirect(() => action(state, form({ phone: "0612345678", email: "synthetic@example.test" })));
      assert.equal(writes(method).length, 2);
    });
  }
}

test("adding a phone from the message popup saves only the phone, once", async () => {
  respond = () => Response.json({ ...member, phone: "+212612345678" });
  assert.deepEqual(await updateMemberPhoneAction(ORGANIZATION_ID, MEMBER_ID, " 06 12 34 56 78 "), { ok: true, phone: "+212612345678" });
  assert.equal(calls.length, 1);
  assert.equal(calls[0].method, "PATCH");
  assert.ok(calls[0].url.endsWith(`/members/${MEMBER_ID}`));
  assert.deepEqual(JSON.parse(calls[0].body), { phone: "06 12 34 56 78" });
  assert.deepEqual(probe.revalidated.map((entry) => entry.path), ["/dashboard", "/dashboard/deadlines", "/dashboard/members", `/dashboard/members/${MEMBER_ID}`]);
  assert.deepEqual(probe.redirects, []);
});

test("a phone that cannot be used never reaches the API", async () => {
  for (const phone of ["", "123", null]) {
    const result = await updateMemberPhoneAction(ORGANIZATION_ID, MEMBER_ID, phone);
    assert.equal(result.ok, false);
    assert.match(result.message, /06 12 34 56 78/);
  }
  assert.equal((await updateMemberPhoneAction(ORGANIZATION_ID, "../staff", "0612345678")).ok, false);
  assert.equal(calls.length, 0);
});

test("a refused or unconfirmed phone is reported without a second write", async () => {
  respond = () => clientError(403, "FORBIDDEN");
  const refused = await updateMemberPhoneAction(ORGANIZATION_ID, MEMBER_ID, "0612345678");
  assert.deepEqual([refused.ok, refused.outcomeUnknown], [false, undefined]);
  respond = serverError;
  const uncertain = await updateMemberPhoneAction(ORGANIZATION_ID, MEMBER_ID, "0612345678");
  assert.deepEqual([uncertain.ok, uncertain.outcomeUnknown], [false, true]);
  assert.equal(writes("PATCH").length, 2);
  assert.deepEqual(probe.revalidated, []);
});

test("a phone correction for a member who left the sites says that nothing was saved", async () => {
  respond = () => clientError(404, "NOT_FOUND");
  assert.deepEqual(await updateMemberPhoneAction(ORGANIZATION_ID, MEMBER_ID, "0612345678"), {
    ok: false, message: "Ce membre n’est plus accessible depuis vos sites. Rien n’a été enregistré.",
  });
});

test("a creation confirmed after the member moved is a success, not an unknown outcome", async () => {
  respond = () => Response.json({ ...member, siteId: id(8) });
  await captureRedirect(() => createMemberAction({ message: null, outcomeUnknown: true }, createForm({ idempotencyKey: ATTEMPT_KEY })));
  assert.equal(writes("POST").length, 1);
});

const NEW_SITE_ID = id(8);
const move = { fromSiteId: SITE_ID, toSiteId: NEW_SITE_ID, reason: "" };

test("a move is one write with its key and both sites, and refreshes the profile", async () => {
  respond = () => Response.json({ ...member, siteId: NEW_SITE_ID });
  assert.deepEqual(await moveMemberAction(ORGANIZATION_ID, MEMBER_ID, ATTEMPT_KEY, { ...move, reason: " Déménagement " }), { ok: true, siteId: NEW_SITE_ID });
  assert.equal(calls.length, 1);
  assert.equal(calls[0].method, "POST");
  assert.ok(calls[0].url.endsWith(`/members/${MEMBER_ID}/site`));
  assert.equal(calls[0].headers["idempotency-key"], ATTEMPT_KEY);
  assert.deepEqual(JSON.parse(calls[0].body), { fromSiteId: SITE_ID, toSiteId: NEW_SITE_ID, reason: "Déménagement" });
  assert.ok(probe.revalidated.some(({ path: revalidated }) => revalidated === `/dashboard/members/${MEMBER_ID}`));

  await moveMemberAction(ORGANIZATION_ID, MEMBER_ID, ATTEMPT_KEY, move);
  assert.equal(JSON.parse(calls[1].body).reason, null);
});

test("each refused move has its own text and changes nothing on screen", async () => {
  for (const [status, code, expected] of [
    [403, "FORBIDDEN", "Vous n’avez pas le droit de changer ce membre de site."],
    [404, "NOT_FOUND", "Ce membre n’est plus accessible depuis vos sites."],
    [409, "BUSINESS_CONFLICT", "Ce membre a déjà changé de site. Rouvrez sa fiche."],
    [409, "ORGANIZATION_NOT_ACTIVE", "Cette salle est en lecture seule tant qu’elle n’est pas active."],
    [401, "UNAUTHENTICATED", "Votre session est terminée. Reconnectez-vous."],
  ]) {
    respond = () => clientError(status, code);
    assert.deepEqual(await moveMemberAction(ORGANIZATION_ID, MEMBER_ID, ATTEMPT_KEY, move), { ok: false, message: expected }, code);
  }
  assert.deepEqual(probe.revalidated, []);
});

test("a move without a readable answer stays uncertain", async () => {
  for (const answer of [serverError, () => Response.json({ ...member, id: id(77) }), () => { throw new TypeError("fetch failed"); }]) {
    respond = answer;
    const result = await moveMemberAction(ORGANIZATION_ID, MEMBER_ID, ATTEMPT_KEY, move);
    assert.deepEqual([result.ok, result.outcomeUnknown], [false, true]);
  }
  assert.deepEqual(probe.revalidated, []);
});

test("archiving and bringing back are one write each and refresh the profile and the list", async () => {
  const archivedAt = "2026-12-28T13:00:00.000Z";
  respond = ({ url }) => Response.json({ ...member, archivedAt: url.endsWith("/archive") ? archivedAt : null });
  for (const [change, path, body] of [
    [{ archived: true, confirmsRunningMembership: false }, "archive", { confirmsRunningMembership: false }],
    [{ archived: true, confirmsRunningMembership: true }, "archive", { confirmsRunningMembership: true }],
    [{ archived: false }, "return", {}],
  ]) {
    calls.length = 0;
    probe.revalidated.length = 0;
    assert.deepEqual(await setMemberArchivedAction(ORGANIZATION_ID, MEMBER_ID, ATTEMPT_KEY, change), { ok: true, archived: change.archived });
    assert.equal(calls.length, 1);
    assert.equal(calls[0].method, "POST");
    assert.ok(calls[0].url.endsWith(`/members/${MEMBER_ID}/${path}`));
    assert.equal(calls[0].headers["idempotency-key"], ATTEMPT_KEY);
    assert.deepEqual(JSON.parse(calls[0].body), body);
    for (const expected of [`/dashboard/members/${MEMBER_ID}`, "/dashboard/members"]) {
      assert.ok(probe.revalidated.some(({ path: revalidated }) => revalidated === expected), expected);
    }
  }
});

const archive = { archived: true, confirmsRunningMembership: false };

test("each refused archive has its own text, and only a running membership asks for a second confirmation", async () => {
  for (const [status, code, message, more = {}] of [
    [403, "FORBIDDEN", "Vous n’avez pas le droit d’archiver ou de réactiver ce membre."],
    [404, "NOT_FOUND", "Ce membre n’est plus accessible depuis vos sites."],
    [409, "MEMBERSHIP_STILL_RUNNING", "Ce membre a encore un abonnement en cours. Rien n’est enregistré pour le moment.", { stillRunning: true }],
    [409, "ORGANIZATION_NOT_ACTIVE", "Cette salle est en lecture seule tant qu’elle n’est pas active."],
    [401, "UNAUTHENTICATED", "Votre session est terminée. Reconnectez-vous."],
  ]) {
    respond = () => clientError(status, code);
    assert.deepEqual(await setMemberArchivedAction(ORGANIZATION_ID, MEMBER_ID, ATTEMPT_KEY, archive), { ok: false, message, ...more }, code);
  }
  assert.deepEqual(probe.revalidated, []);
});

test("an archive without a readable answer stays uncertain", async () => {
  for (const answer of [serverError, () => Response.json({ ...member, id: id(77) }), () => { throw new TypeError("fetch failed"); }]) {
    respond = answer;
    const result = await setMemberArchivedAction(ORGANIZATION_ID, MEMBER_ID, ATTEMPT_KEY, archive);
    assert.deepEqual([result.ok, result.outcomeUnknown], [false, true]);
  }
  assert.deepEqual(probe.revalidated, []);
});

test("an invalid archive never reaches the API", async () => {
  for (const [memberId, key, change] of [
    ["../staff", ATTEMPT_KEY, archive], [MEMBER_ID, "short", archive], [MEMBER_ID, ATTEMPT_KEY, { archived: true }],
    [MEMBER_ID, ATTEMPT_KEY, { archived: "yes" }], [MEMBER_ID, ATTEMPT_KEY, null],
  ]) assert.equal((await setMemberArchivedAction(ORGANIZATION_ID, memberId, key, change)).ok, false);
  assert.equal(calls.length, 0);
});

test("an invalid move never reaches the API", async () => {
  for (const [memberId, key, value] of [
    ["../staff", ATTEMPT_KEY, move], [MEMBER_ID, "short", move], [MEMBER_ID, ATTEMPT_KEY, { ...move, toSiteId: SITE_ID }],
    [MEMBER_ID, ATTEMPT_KEY, { ...move, toSiteId: "x" }], [MEMBER_ID, ATTEMPT_KEY, { ...move, reason: "a".repeat(501) }],
  ]) assert.equal((await moveMemberAction(ORGANIZATION_ID, memberId, key, value)).ok, false);
  assert.equal(calls.length, 0);
});

const sentReminder = { kind: "overdue", language: "darija", periodId: id(8) };
const savedReminder = { id: id(9), kind: "overdue", language: "darija", subjectDate: "2026-12-01", sentAt: "2026-12-28T10:00:00.000Z", sentByName: null };
const confirmReminder = (changes = {}) => confirmReminderAction(ORGANIZATION_ID, changes.membershipId ?? id(7), changes.key ?? ATTEMPT_KEY, changes.reminder ?? sentReminder);

test("a confirmed reminder is one write with its key, without the text or the phone, and reloads no page", async () => {
  respond = () => Response.json(savedReminder, { status: 201 });
  assert.deepEqual(await confirmReminder(), { ok: true });
  assert.equal(calls.length, 1);
  assert.equal(calls[0].method, "POST");
  assert.ok(calls[0].url.endsWith(`/membership-deadlines/${id(7)}/reminders`));
  assert.equal(calls[0].headers["idempotency-key"], ATTEMPT_KEY);
  assert.deepEqual(JSON.parse(calls[0].body), sentReminder);
  assert.deepEqual(probe.revalidated, []);
});

test("each refused or unconfirmed reminder keeps its reason", async () => {
  for (const [status, code, reason] of [
    [401, "UNAUTHENTICATED", "session"], [403, "FORBIDDEN", "access"], [404, "NOT_FOUND", "access"],
    [409, "ORGANIZATION_NOT_ACTIVE", "inactive"], [409, "BUSINESS_CONFLICT", "failed"], [400, "VALIDATION_ERROR", "failed"],
  ]) {
    respond = () => clientError(status, code);
    assert.deepEqual(await confirmReminder(), { ok: false, reason }, code);
  }
  for (const answer of [serverError, () => Response.json({ ...savedReminder, kind: "expired" }), () => { throw new TypeError("fetch failed"); }]) {
    respond = answer;
    assert.deepEqual(await confirmReminder(), { ok: false, reason: "uncertain" });
  }
});

test("an invalid reminder never reaches the API", async () => {
  for (const changes of [
    { membershipId: "../members" }, { key: "short" }, { reminder: { ...sentReminder, periodId: null } }, { reminder: { ...sentReminder, message: "Salam" } },
  ]) assert.deepEqual(await confirmReminder(changes), { ok: false, reason: "failed" });
  assert.equal(calls.length, 0);
});

const COVERAGE_PLAN_ID = id(6);
const COVERAGE_PROTECTED = {
  id: id(52), memberCode: "124", fullName: "Karim Alaoui", siteId: SITE_ID,
  reason: "covered", coveredUntil: "2027-04-30",
};
const coveragePreview = (overrides = {}) => ({
  selected: 1, change: [MEMBER_ID], protected: [], missing: 0,
  plan: { id: COVERAGE_PLAN_ID, name: "Mensuel" }, endDate: "2027-04-30", ...overrides,
});
const validationMessage = "Vérifiez la formule, la date de fin et les membres sélectionnés.";

test("a coverage preview is one POST with the selection and writes nothing", async () => {
  respond = () => Response.json(coveragePreview());
  assert.deepEqual(await previewCoverageBatchAction(ORGANIZATION_ID, COVERAGE_PLAN_ID, "2027-04-30", { memberIds: [MEMBER_ID] }), {
    ok: true, preview: coveragePreview(),
  });
  assert.equal(calls.length, 1);
  assert.equal(calls[0].method, "POST");
  assert.ok(calls[0].url.endsWith("/memberships/coverage-batch/preview"));
  assert.equal(calls[0].headers["idempotency-key"], undefined);
  assert.deepEqual(JSON.parse(calls[0].body), {
    planId: COVERAGE_PLAN_ID, endDate: "2027-04-30", selection: { memberIds: [MEMBER_ID] },
  });
  assert.deepEqual(probe.revalidated, []);

  const filteredPreview = coveragePreview({ selected: 3, change: [MEMBER_ID, id(8)], protected: [], missing: 1 });
  respond = () => Response.json(filteredPreview);
  assert.deepEqual(await previewCoverageBatchAction(ORGANIZATION_ID, COVERAGE_PLAN_ID, "2027-04-30", {
    filter: { q: "  Amine ", siteId: SITE_ID, status: "active", coverage: "none" },
  }), { ok: true, preview: filteredPreview });
  assert.equal(calls.length, 2);
  assert.deepEqual(JSON.parse(calls[1].body), {
    planId: COVERAGE_PLAN_ID,
    endDate: "2027-04-30",
    selection: { filter: { q: "Amine", siteId: SITE_ID, status: "active", coverage: "none" } },
  });
  assert.deepEqual(probe.revalidated, []);
});

test("each refused coverage preview has its own text and code", async () => {
  for (const [status, code, expected, keptCode = true] of [
    [409, "COVERAGE_BATCH_TOO_LARGE", "Plus de 500 membres"],
    [409, "BUSINESS_CONFLICT", "Cette formule est archivée. Choisissez une formule active."],
    [404, "NOT_FOUND", "Cette formule n’est pas disponible dans cette salle."],
    [403, "FORBIDDEN", "Vous n’avez pas le droit de donner une formule à plusieurs membres."],
    [409, "ORGANIZATION_NOT_ACTIVE", "Cette salle est en lecture seule tant qu’elle n’est pas active."],
    [401, "UNAUTHENTICATED", "Votre session est terminée. Reconnectez-vous."],
    [400, "VALIDATION_ERROR", validationMessage],
  ]) {
    respond = () => clientError(status, code);
    const result = await previewCoverageBatchAction(ORGANIZATION_ID, COVERAGE_PLAN_ID, "2027-04-30", { memberIds: [MEMBER_ID] });
    assert.deepEqual(result, { ok: false, message: expected, ...(keptCode ? { code } : {}) }, code);
  }
  assert.deepEqual(probe.revalidated, []);
});

test("a coverage preview without a readable answer asks to try again without writing", async () => {
  for (const answer of [
    serverError,
    () => Response.json({ ...coveragePreview(), endDate: "2027-02-29" }),
    () => { throw new TypeError("fetch failed"); },
  ]) {
    respond = answer;
    assert.deepEqual(
      await previewCoverageBatchAction(ORGANIZATION_ID, COVERAGE_PLAN_ID, "2027-04-30", { memberIds: [MEMBER_ID] }),
      { ok: false, message: "Nous n’avons pas pu vérifier les membres. Réessayez." },
    );
  }
  assert.deepEqual(probe.revalidated, []);
});

test("an invalid coverage preview never reaches the API", async () => {
  const tooMany = Array.from({ length: 501 }, (_, index) => id(1000 + index));
  for (const [organizationId, planId, endDate, selection] of [
    ["bad", COVERAGE_PLAN_ID, "2027-04-30", { memberIds: [MEMBER_ID] }],
    [ORGANIZATION_ID, "bad", "2027-04-30", { memberIds: [MEMBER_ID] }],
    [ORGANIZATION_ID, COVERAGE_PLAN_ID, "2027-02-30", { memberIds: [MEMBER_ID] }],
    [ORGANIZATION_ID, COVERAGE_PLAN_ID, "2027-04-30T00:00:00Z", { memberIds: [MEMBER_ID] }],
    [ORGANIZATION_ID, COVERAGE_PLAN_ID, "2027-04-30", null],
    [ORGANIZATION_ID, COVERAGE_PLAN_ID, "2027-04-30", {}],
    [ORGANIZATION_ID, COVERAGE_PLAN_ID, "2027-04-30", { memberIds: [] }],
    [ORGANIZATION_ID, COVERAGE_PLAN_ID, "2027-04-30", { memberIds: [MEMBER_ID, MEMBER_ID] }],
    [ORGANIZATION_ID, COVERAGE_PLAN_ID, "2027-04-30", { memberIds: tooMany }],
    [ORGANIZATION_ID, COVERAGE_PLAN_ID, "2027-04-30", { filter: { q: "a" } }],
    [ORGANIZATION_ID, COVERAGE_PLAN_ID, "2027-04-30", { filter: { status: "archived" } }],
    [ORGANIZATION_ID, COVERAGE_PLAN_ID, "2027-04-30", { memberIds: [MEMBER_ID], filter: {} }],
  ]) {
    assert.deepEqual(await previewCoverageBatchAction(organizationId, planId, endDate, selection), { ok: false, message: validationMessage });
  }
  assert.equal(calls.length, 0);
});

test("a coverage save is one keyed POST and revalidates only members, memberships and deadlines after success", async () => {
  respond = () => Response.json({ state: "assigned", count: 2 });
  assert.deepEqual(await assignCoverageBatchAction(ORGANIZATION_ID, ATTEMPT_KEY, COVERAGE_PLAN_ID, "2027-04-30", [MEMBER_ID, id(8)]), {
    ok: true, result: { state: "assigned", count: 2 },
  });
  assert.equal(calls.length, 1);
  assert.equal(calls[0].method, "POST");
  assert.ok(calls[0].url.endsWith("/memberships/coverage-batch"));
  assert.equal(calls[0].headers["idempotency-key"], ATTEMPT_KEY);
  assert.deepEqual(JSON.parse(calls[0].body), {
    planId: COVERAGE_PLAN_ID, endDate: "2027-04-30", memberIds: [MEMBER_ID, id(8)],
  });
  assert.deepEqual(
    probe.revalidated.map((entry) => entry.path),
    ["/dashboard/members", "/dashboard/memberships", "/dashboard/deadlines"],
  );
  assert.deepEqual(probe.redirects, []);
});

test("a changed coverage save writes nothing and the same key succeeds with the new list", async () => {
  const changed = { state: "changed", change: [MEMBER_ID], protected: [COVERAGE_PROTECTED], missing: 1 };
  respond = () => Response.json(changed);
  assert.deepEqual(await assignCoverageBatchAction(ORGANIZATION_ID, ATTEMPT_KEY, COVERAGE_PLAN_ID, "2027-04-30", [MEMBER_ID, id(8)]), {
    ok: true, result: changed,
  });
  assert.deepEqual(probe.revalidated, []);
  assert.equal(writes("POST").length, 1);

  respond = () => Response.json({ state: "assigned", count: 1 });
  assert.deepEqual(await assignCoverageBatchAction(ORGANIZATION_ID, ATTEMPT_KEY, COVERAGE_PLAN_ID, "2027-04-30", [MEMBER_ID]), {
    ok: true, result: { state: "assigned", count: 1 },
  });
  const [first, second] = writes("POST");
  assert.equal(second.headers["idempotency-key"], ATTEMPT_KEY);
  assert.deepEqual(JSON.parse(second.body).memberIds, [MEMBER_ID]);
  assert.notEqual(first.body, second.body);
  assert.deepEqual(
    probe.revalidated.map((entry) => entry.path),
    ["/dashboard/members", "/dashboard/memberships", "/dashboard/deadlines"],
  );
});

test("each refused coverage save is definite and changes nothing", async () => {
  for (const [status, code, expected] of [
    [403, "FORBIDDEN", "Vous n’avez pas le droit de donner une formule à plusieurs membres."],
    [404, "NOT_FOUND", "Cette formule n’est pas disponible dans cette salle."],
    [409, "ORGANIZATION_NOT_ACTIVE", "Cette salle est en lecture seule tant qu’elle n’est pas active."],
    [409, "BUSINESS_CONFLICT", "Cette formule est archivée. Choisissez une formule active."],
    [400, "VALIDATION_ERROR", validationMessage],
    [401, "UNAUTHENTICATED", "Votre session est terminée. Reconnectez-vous."],
  ]) {
    respond = () => clientError(status, code);
    assert.deepEqual(await assignCoverageBatchAction(ORGANIZATION_ID, ATTEMPT_KEY, COVERAGE_PLAN_ID, "2027-04-30", [MEMBER_ID]), {
      ok: false, message: expected, code,
    }, code);
  }
  assert.deepEqual(probe.revalidated, []);
  assert.deepEqual(probe.redirects, []);
});

test("a coverage save without a readable answer stays uncertain with the same key and revalidates nothing", async () => {
  for (const answer of [
    serverError,
    () => Response.json({ state: "assigned", count: 0 }),
    () => { throw new TypeError("fetch failed"); },
  ]) {
    respond = answer;
    const result = await assignCoverageBatchAction(ORGANIZATION_ID, ATTEMPT_KEY, COVERAGE_PLAN_ID, "2027-04-30", [MEMBER_ID]);
    assert.equal(result.ok, false);
    assert.equal(result.outcomeUnknown, true);
    assert.match(result.message, /pas pu confirmer/);
    assert.match(result.message, /Vérifier le résultat/);
  }
  assert.deepEqual(probe.revalidated, []);
  assert.ok(writes("POST").every((call) => call.headers["idempotency-key"] === ATTEMPT_KEY));
});

test("an invalid coverage save never reaches the API", async () => {
  const tooMany = Array.from({ length: 501 }, (_, index) => id(1000 + index));
  for (const [organizationId, key, planId, endDate, memberIds] of [
    ["bad", ATTEMPT_KEY, COVERAGE_PLAN_ID, "2027-04-30", [MEMBER_ID]],
    [ORGANIZATION_ID, "short", COVERAGE_PLAN_ID, "2027-04-30", [MEMBER_ID]],
    [ORGANIZATION_ID, ATTEMPT_KEY, "bad", "2027-04-30", [MEMBER_ID]],
    [ORGANIZATION_ID, ATTEMPT_KEY, COVERAGE_PLAN_ID, "2027-02-30", [MEMBER_ID]],
    [ORGANIZATION_ID, ATTEMPT_KEY, COVERAGE_PLAN_ID, "2027-04-30", []],
    [ORGANIZATION_ID, ATTEMPT_KEY, COVERAGE_PLAN_ID, "2027-04-30", tooMany],
    [ORGANIZATION_ID, ATTEMPT_KEY, COVERAGE_PLAN_ID, "2027-04-30", [MEMBER_ID, MEMBER_ID]],
    [ORGANIZATION_ID, ATTEMPT_KEY, COVERAGE_PLAN_ID, "2027-04-30", ["bad"]],
    [ORGANIZATION_ID, ATTEMPT_KEY, COVERAGE_PLAN_ID, "2027-04-30", "ids"],
  ]) {
    assert.deepEqual(await assignCoverageBatchAction(organizationId, key, planId, endDate, memberIds), { ok: false, message: validationMessage });
  }
  assert.equal(calls.length, 0);
});
