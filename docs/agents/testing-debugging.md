# Validation and debugging

Choose checks for the changed boundary. Run the repository's actual scripts, record command and outcome, and separate local proof from hosted acceptance.

| Change | Minimum useful validation |
|---|---|
| Docs or low-impact config description | Link/command/reference review; relevant script checks if executable contracts changed |
| Pure domain logic | Unit tests for behavior and edge cases |
| Web session/routing | Web checks plus browser journeys for changed auth/access path |
| API HTTP contract | API checks and positive/negative HTTP tests; business-table access also requires isolated real PostgreSQL acceptance, even when no SQL migration changes |
| Database/auth/RLS/migration | Isolated PostgreSQL and negative tenant/site tests; migration/catalog verification |
| Delivery script or CI | Script tests, current-head pipeline and protected-mode evidence before claiming delivery |

`pnpm check` covers web/API/delivery checks; `pnpm test:database` is separate. Mocks can check routing and response mapping but cannot establish database policy safety. CI's PostgreSQL instance is isolated, not hosted DEV/PROD proof. Use synthetic fixtures; never weaken an assertion or security grant to make a gate green. Keep a pre-existing failure distinct from a regression introduced by your diff. Add tests for a concrete bug, not a prose change that mirrors its own wording.

CircleCI currently mirrors application and isolated database validation as a pilot. GitLab remains the enforced source for validation, approval and delivery until hosted status association and merge-blocking behavior are proven; see [CI and shipping](git-ci-shipping.md). Only MR workflows opt into a lockfile/toolchain/platform-keyed pnpm store cache. Protected-branch workflows do not consume or publish that cache. Hosted cache reuse and timing remain unmeasured until CircleCI history is accessible.

For Sonar review, run `pnpm sonar:pr <iid>` locally, inspect MR issues and address relevant findings. After fixes, verify fresh analysis when available; report unavailable, stale or unverified scope honestly. Sonar is not a CI gate. Application/database CI and independent current-head approval remain required. See [local Sonar review](sonar-review.md).

Reproduce with the exact branch/commit, selected environment, request ID, relevant role and minimal safe inputs. Form one hypothesis, inspect the nearest boundary, change the root cause, rerun the smallest relevant check, then broaden only if evidence requires it. Report what remains unverified.

## Manual branch testing on shared DEV

- Run the branch API with approved DEV runtime env.
- Use `gymtrack_runtime` through `DATABASE_URL`; never `MIGRATION_DATABASE_URL`.
- Use owned synthetic fixtures; coordinate cleanup.
- Verify `GET /health/database` readiness and the changed HTTP behavior.
- Check roles, selected organization, site scope, revocation and lifecycle.
- Test deployed API compatibility after pre-merge SQL application.

## Isolated acceptance

- Reuse `apps/api/test/support/customer-postgres-harness.ts` and `customer-test-fixtures.ts`.
- Prove both allowed and denied access under the restricted runtime role.
- Preservation tests create independent fixtures, assert rows exist, capture concrete values, perform an actual transition and recheck values.
- Missing local PostgreSQL tools means that capability is unavailable. It does not authorize test-isolated/reset scripts against shared DEV.
- CI isolated proof is separate from hosted acceptance.

## Evidence

- Command or endpoint, candidate SHA, environment, role or scenario.
- Expected result and actual result.
- Remaining limitation or unverified claim.

| Symptom | Inspect first |
|---|---|
| Empty rows | Live staff/site state, runtime role and transaction-local identity; compare direct policy tests |
| `401` versus `403` | JWT verification/session expiry versus live authorization |
| Stale session/logout | identity-keyed state, context selection, late requests and cache isolation |
| Wrong environment | target registry, exact app/config SHA, credential owner and deployment alias |
| Pool exhaustion | connection limits, transaction lifetime and hosting mode |
| Migration drift | registered checksum, live history, catalog and last successful delivery step |
| Vercel-only failure | build-time/public versus server-only variables, runtime logs and readiness |
| Cache/hydration issue | server/client data boundary, per-user caching and browser evidence |
| Platform-specific script failure | supported shell/Node path and CI image; avoid assuming Windows/Linux parity |

Never print secrets to debug. A deployment request or green build alone is not a successful alias publication. See [CI/shipping](git-ci-shipping.md).
