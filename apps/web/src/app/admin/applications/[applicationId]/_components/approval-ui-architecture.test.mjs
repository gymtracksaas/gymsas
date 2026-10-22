import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

/**
 * Structural invariants of the GYM-78 approval journey.
 *
 * The behaviour of the pure modules is tested directly in
 * `admin.test.mjs` and `provisioning-state.test.mjs`. What is left is only
 * visible at the module level: that the approve control exists only for a
 * pending application, that the confirmation is a deliberate second step with
 * a cancel and a pending state, that progress and retry come from the
 * persisted operation, and that no copy claims more than the stored state.
 *
 * Prose in a doc comment must not satisfy a structural guard, so every content
 * assertion runs against comment-stripped source. No network, no request
 * context, no rendering.
 */

const HERE = dirname(fileURLToPath(import.meta.url));
const DETAIL_DIR = resolve(HERE, "..");
const COMPONENTS_DIR = join(DETAIL_DIR, "_components");
const ACTIONS_DIR = join(DETAIL_DIR, "_actions");
const PAGE = join(DETAIL_DIR, "page.tsx");
const APPROVE_FORM = join(COMPONENTS_DIR, "approve-form.tsx");
const RETRY_FORM = join(COMPONENTS_DIR, "retry-provisioning-form.tsx");
const PROVISIONING_STATE = join(DETAIL_DIR, "..", "_components", "provisioning-state.ts");
const APPROVE_ACTION = join(ACTIONS_DIR, "approve-application.ts");
const RETRY_ACTION = join(ACTIONS_DIR, "retry-provisioning.ts");

/** Strip comments so a module may document the rules it is held to. */
function code(text) {
  return text
    .replace(/\/\*[\s\S]*?\*\//g, " ")
    .replace(/(^|[^:])\/\/[^\n]*/g, "$1");
}

const read = (path) => code(readFileSync(path, "utf8"));

test("the approve control exists only inside the pending branch", () => {
  const page = read(PAGE);
  const decidable = page.indexOf("decidable ?");
  const approve = page.indexOf("<ApproveApplicationForm");
  const reject = page.indexOf("<RejectApplicationForm");
  assert.ok(decidable > -1, "the page still branches on the decision state");
  assert.ok(approve > decidable, "the approve control is inside the decidable branch");
  assert.ok(reject > decidable, "the reject control stays in the same branch");
  // The old disabled placeholder must be gone.
  assert.ok(!page.includes("Approve (unavailable)"));
  assert.ok(!page.includes("disabled"));
});

test("the confirmation is a deliberate second step with cancel and pending states", () => {
  const form = read(APPROVE_FORM);
  assert.ok(form.includes("useActionState"), "the form consumes the server action state");
  assert.ok(form.includes("useState(false)"), "confirmation starts closed");
  assert.ok(form.includes("Confirm approval"), "the confirmation is named");
  assert.ok(form.includes("cancel") || form.includes("Cancel"), "a cancel control exists");
  assert.ok(form.includes("disabled={pending}"), "both steps disable while pending");
  assert.ok(form.includes('name="decisionVersion"'), "the expected version travels with the form");
  assert.ok(form.includes('type="hidden"'), "the version is not an editable field");
  // A conflict closes the confirmation once the stored state is re-read.
  assert.ok(form.includes("state.conflict"), "a conflict is observed");
  assert.ok(form.includes("setConfirming(false)"), "a conflict closes the confirmation");
  assert.ok(form.includes("RestoreFocus") || form.includes("focus()"), "cancel restores focus");
});

test("progress, failure and retry are rendered from the persisted server state", () => {
  const page = read(PAGE);
  assert.ok(page.includes("describeAdminProvisioningState(load.provisioning)"));
  assert.ok(page.includes("provisioning.kind !== \"not_started\""));
  assert.ok(page.includes("provisioning.retryable"), "retry follows the server flag");
  assert.ok(page.includes("<RetryProvisioningForm"), "the retry control is an explicit command");

  const retry = read(RETRY_FORM);
  assert.ok(retry.includes("useActionState"));
  assert.ok(retry.includes("disabled={pending}"));
  assert.ok(!retry.includes("useEffect"), "nothing retries automatically");
  assert.ok(!retry.includes("setInterval") && !retry.includes("setTimeout"));
});

test("the actions never resubmit and never retry automatically", () => {
  const approve = read(APPROVE_ACTION);
  assert.ok(approve.includes("approveAdminApplication"));
  assert.ok(approve.includes("revalidatePath"));
  assert.ok(!approve.includes("retryAdminApplicationProvisioning"));
  assert.ok(!approve.includes("useEffect"));

  const retry = read(RETRY_ACTION);
  assert.ok(retry.includes("retryAdminApplicationProvisioning"));
  assert.ok(retry.includes("revalidatePath"));
  assert.ok(!retry.includes("approveAdminApplication"));
});

test("the approval copy never claims an active gym, a sign-in or a sent credential", () => {
  const sources = [
    read(PROVISIONING_STATE),
    read(PAGE),
    read(APPROVE_FORM),
    read(RETRY_FORM),
  ].join("\n");
  for (const forbidden of [
    "gym is active",
    "onboarding completed",
    "can log in",
    "can sign in",
    "credentials sent",
    "password emailed",
    "temporary password",
  ]) {
    assert.ok(
      !sources.toLowerCase().includes(forbidden),
      `the UI must not claim: ${forbidden}`,
    );
  }
});
