import assert from "node:assert/strict";
import module from "node:module";
import path from "node:path";
import test, { beforeEach } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const CUSTOMER_API_PATH = pathToFileURL(path.join(HERE, "../../../../lib/api/customer-api.ts")).href;
const API_LIBRARY_PATH = pathToFileURL(path.join(HERE, "../../../../lib/api/")).href;

const NEXT_CACHE_STUB = `
export function revalidatePath(path, type) {
  globalThis.__autoArchiveActionsProbe.revalidated.push({ path, type });
}
`;

const API_AUTH_STUB = `
export async function getRequestAuth() {
  return globalThis.__autoArchiveActionsProbe.auth;
}
`;

const probe = {
  auth: { user: { id: "00000000-0000-4000-8000-000000000010", email: "owner@example.test" }, accessToken: "verified-token" },
  revalidated: [],
};
globalThis.__autoArchiveActionsProbe = probe;

module.registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier === "next/cache") return { url: "test-stub:next-cache", shortCircuit: true };
    if (specifier === "next/navigation") return { url: "test-stub:next-navigation", shortCircuit: true };
    if (specifier === "@/lib/api/customer-api") return { url: CUSTOMER_API_PATH, shortCircuit: true };
    if (specifier === "./auth.ts" && context.parentURL?.startsWith(API_LIBRARY_PATH)) {
      return { url: "test-stub:api-auth", shortCircuit: true };
    }
    return nextResolve(specifier, context);
  },
  load(url, context, nextLoad) {
    if (url === "test-stub:next-cache") return { format: "module", source: NEXT_CACHE_STUB, shortCircuit: true };
    if (url === "test-stub:next-navigation") return { format: "module", source: "export function redirect() { throw new Error('unexpected redirect'); }", shortCircuit: true };
    if (url === "test-stub:api-auth") return { format: "module", source: API_AUTH_STUB, shortCircuit: true };
    return nextLoad(url, context);
  },
});

const { keepAutoArchiveMemberAction } = await import("./actions.ts");
const { AUTO_ARCHIVE_CONFLICT_MESSAGE, AUTO_ARCHIVE_PATH, AUTO_ARCHIVE_UNCERTAIN_MESSAGE } = await import("./contracts.ts");

const API_URL = "https://api.example.test";
process.env.NEXT_PUBLIC_API_URL = API_URL;

const id = (n) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const ORGANIZATION_ID = id(1);
const MEMBER_ID = id(3);
const OTHER_MEMBER_ID = id(4);

const calls = [];
let respond = () => {
  throw new Error("no API answer configured");
};

globalThis.fetch = async (url, init = {}) => {
  const method = (init.method ?? "GET").toUpperCase();
  const target = String(url);
  calls.push({ method, url: target, body: init.body, headers: init.headers });
  return respond({ method, url: target, body: init.body });
};

beforeEach(() => {
  calls.length = 0;
  probe.revalidated = [];
  respond = () => Response.json({ memberId: MEMBER_ID, keptUntil: "2027-12-24" });
});

function clientError(status, code) {
  return Response.json(
    { statusCode: status, error: "Error", code, message: "refused" },
    { status },
  );
}

function posts() {
  return calls.filter((call) => call.method === "POST");
}

function body(value) {
  return typeof value === "string" ? JSON.parse(value) : value;
}

test("keeping a member sends one empty POST and revalidates only this page", async () => {
  const result = await keepAutoArchiveMemberAction(ORGANIZATION_ID, MEMBER_ID);
  assert.deepEqual(result, { ok: true, keptUntil: "2027-12-24" });
  assert.equal(calls.length, 1);
  assert.equal(posts().length, 1);
  const [call] = calls;
  assert.equal(new URL(call.url).pathname, `/members/${MEMBER_ID}/auto-archive/keep`);
  assert.deepEqual(body(call.body), {});
  assert.equal(call.headers["x-organization-id"], ORGANIZATION_ID);
  assert.deepEqual(probe.revalidated, [{ path: AUTO_ARCHIVE_PATH, type: undefined }]);
});

test("a member no longer in the list returns the conflict message and refreshes nothing", async () => {
  respond = () => clientError(409, "BUSINESS_CONFLICT");
  const result = await keepAutoArchiveMemberAction(ORGANIZATION_ID, MEMBER_ID);
  assert.deepEqual(result, { ok: false, message: AUTO_ARCHIVE_CONFLICT_MESSAGE, conflict: true });
  assert.equal(posts().length, 1);
  assert.deepEqual(probe.revalidated, []);
});

test("definite refusals use the shared member wording and never revalidate", async () => {
  for (const [status, code, message] of [
    [403, "FORBIDDEN", "Vous n’avez pas accès à cette salle ou à ce site."],
    [404, "NOT_FOUND", "Ce membre n’est pas disponible dans la salle sélectionnée."],
    [409, "ORGANIZATION_NOT_ACTIVE", "Cette salle est en lecture seule tant qu’elle n’est pas active."],
    [401, "UNAUTHENTICATED", "Votre session est terminée. Reconnectez-vous."],
    [400, "VALIDATION_FAILED", "Vérifiez les informations du membre, puis réessayez."],
  ]) {
    probe.revalidated = [];
    calls.length = 0;
    respond = () => clientError(status, code);
    const result = await keepAutoArchiveMemberAction(ORGANIZATION_ID, MEMBER_ID);
    assert.deepEqual(result, { ok: false, message }, code);
    assert.equal(posts().length, 1, code);
    assert.deepEqual(probe.revalidated, [], code);
  }
});

test("an unconfirmed keep stays uncertain, revalidates nothing and may be retried", async () => {
  respond = () => Response.json({ statusCode: 500, code: "INTERNAL_ERROR" }, { status: 500 });
  const first = await keepAutoArchiveMemberAction(ORGANIZATION_ID, MEMBER_ID);
  assert.deepEqual(first, { ok: false, message: AUTO_ARCHIVE_UNCERTAIN_MESSAGE, outcomeUnknown: true });
  assert.deepEqual(probe.revalidated, []);

  respond = () => {
    throw new TypeError("fetch failed");
  };
  const network = await keepAutoArchiveMemberAction(ORGANIZATION_ID, MEMBER_ID);
  assert.deepEqual(network, { ok: false, message: AUTO_ARCHIVE_UNCERTAIN_MESSAGE, outcomeUnknown: true });
  assert.deepEqual(probe.revalidated, []);

  respond = () => Response.json({ memberId: MEMBER_ID, keptUntil: "2027-12-24" });
  const retried = await keepAutoArchiveMemberAction(ORGANIZATION_ID, MEMBER_ID);
  assert.deepEqual(retried, { ok: true, keptUntil: "2027-12-24" });
  assert.equal(posts().length, 3);
  for (const call of posts()) assert.deepEqual(body(call.body), {});
  assert.deepEqual(probe.revalidated, [{ path: AUTO_ARCHIVE_PATH, type: undefined }]);
});

test("a malformed or mismatched keep response is uncertain, not success", async () => {
  for (const payload of [
    { memberId: OTHER_MEMBER_ID, keptUntil: "2027-12-24" },
    { memberId: MEMBER_ID, keptUntil: "24/12/2027" },
    { memberId: MEMBER_ID },
    { keptUntil: "2027-12-24" },
    null,
  ]) {
    probe.revalidated = [];
    respond = () => Response.json(payload);
    const result = await keepAutoArchiveMemberAction(ORGANIZATION_ID, MEMBER_ID);
    assert.deepEqual(result, { ok: false, message: AUTO_ARCHIVE_UNCERTAIN_MESSAGE, outcomeUnknown: true }, JSON.stringify(payload));
    assert.deepEqual(probe.revalidated, [], JSON.stringify(payload));
  }
});

test("forged identifiers never reach the API", async () => {
  for (const [organizationId, memberId] of [
    ["../staff", MEMBER_ID],
    ["not-a-uuid", MEMBER_ID],
    [ORGANIZATION_ID, "../members"],
    [ORGANIZATION_ID, ""],
  ]) {
    const result = await keepAutoArchiveMemberAction(organizationId, memberId);
    assert.equal(result.ok, false);
    assert.equal(typeof result.message, "string");
    assert.deepEqual(probe.revalidated, []);
  }
  assert.equal(calls.length, 0);
});
