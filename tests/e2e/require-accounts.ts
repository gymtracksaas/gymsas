import {
  assertAccountSafety,
  assertSafeTarget,
  missingAccountConfiguration,
} from "./environment.ts";

assertSafeTarget();
const missing = missingAccountConfiguration();
if (missing.length) {
  // Variable names only; never print supplied credentials or URLs.
  throw new Error(
    `BLOCKED: dedicated QA fixture configuration missing: ${missing.join(", ")}`,
  );
}
assertAccountSafety();
