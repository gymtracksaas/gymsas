import module from "node:module";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import test from "node:test";
import assert from "node:assert/strict";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const CUSTOMER_API_PATH = pathToFileURL(path.join(HERE, "../../../lib/api/customer-api.ts")).href;

module.registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier === "@/lib/api/customer-api") return { url: CUSTOMER_API_PATH, shortCircuit: true };
    if (/^\.{1,2}\/[A-Za-z0-9/_-]+$/.test(specifier)) return nextResolve(`${specifier}.ts`, context);
    return nextResolve(specifier, context);
  },
});

const { deadlineExportHref, deadlineFilters, deadlinesHref } = await import("./data.ts");

const id = (n) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;

test("the deadlines view filter accepts today, upcoming, overdue and expired", () => {
  for (const view of ["today", "upcoming", "overdue", "expired"]) {
    assert.deepEqual(deadlineFilters({ view }), { view, siteId: undefined }, view);
  }
  assert.deepEqual(deadlineFilters({}), { view: "today", siteId: undefined }, "today stays the default");
  assert.deepEqual(deadlineFilters({ view: "expired", siteId: id(2) }), { view: "expired", siteId: id(2) });
  for (const broken of [{ view: "all" }, { view: ["expired"] }, { siteId: ["x"] }]) {
    assert.equal(deadlineFilters(broken), null, JSON.stringify(broken));
  }
});

test("deadline links keep the view, site, organization and offset", () => {
  const filters = { view: "expired", siteId: id(2) };
  assert.equal(
    deadlinesHref(id(1), filters, 25),
    `/dashboard/deadlines?view=expired&siteId=${id(2)}&organization=${id(1)}&offset=25`,
  );
  assert.equal(
    deadlineExportHref(id(1), { view: "today", siteId: undefined }),
    `/dashboard/deadlines/export?view=today&organization=${id(1)}`,
  );
});
