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

test("each list accepts only its own filter", () => {
  assert.deepEqual(deadlineFilters({}), { view: "renewal" }, "every role can read the default list");
  for (const late of ["1-7", "8-30", "over-30"]) assert.deepEqual(deadlineFilters({ view: "unpaid", late }), { view: "unpaid", late });
  for (const ends of ["today", "soon", "ended"]) assert.deepEqual(deadlineFilters({ view: "renewal", ends }), { view: "renewal", ends });
  assert.deepEqual(deadlineFilters({ view: "unpaid", siteId: id(2), late: "" }), { view: "unpaid", siteId: id(2) });
  for (const broken of [
    { view: "all" }, { view: ["unpaid"] }, { view: "toString" }, { siteId: ["x"] }, { view: "unpaid", late: "9" }, { view: "unpaid", late: ["1-7"] },
    { view: "unpaid", ends: "soon" }, { view: "renewal", late: "1-7" }, { late: "1-7" }, { view: "expired", ends: "soon" },
  ]) {
    assert.equal(deadlineFilters(broken), null, JSON.stringify(broken));
  }
});

test("the links of the previous version open the right list", () => {
  assert.deepEqual(deadlineFilters({ view: "overdue", siteId: id(2) }), { view: "unpaid", siteId: id(2) });
  assert.deepEqual(deadlineFilters({ view: "today" }), { view: "renewal", ends: "today" });
  assert.deepEqual(deadlineFilters({ view: "upcoming" }), { view: "renewal", ends: "soon" });
  assert.deepEqual(deadlineFilters({ view: "expired" }), { view: "renewal", ends: "ended" });
});

test("deadline links keep the view, site, organization and offset", () => {
  const filters = { view: "renewal", siteId: id(2), ends: "ended" };
  assert.equal(
    deadlinesHref(id(1), filters, 25),
    `/dashboard/deadlines?view=renewal&siteId=${id(2)}&ends=ended&organization=${id(1)}&offset=25`,
  );
  assert.equal(
    deadlineExportHref(id(1), { view: "unpaid", late: "8-30" }),
    `/dashboard/deadlines/export?view=unpaid&late=8-30&organization=${id(1)}`,
  );
});
