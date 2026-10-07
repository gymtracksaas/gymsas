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

CircleCI application and isolated database validation route non-protected branch pushes through the untrusted workflow and develop/main pushes through a protected workflow; tags are excluded. GitLab remains the enforced source for validation and approval until all-branch hosted execution and trusted-controller merge blocking are proven; delivery/migrations remain under their existing safeguards. See [CI and shipping](git-ci-shipping.md) and [controller/cutover status](circleci-cutover.md). Only untrusted jobs opt into lockfile/toolchain/platform-keyed pnpm-store caching. The owner-reported pilot jobs passed on `7b98400cb96732bb8d268a40d0cf64bfc971685e`; status `16990518760` is associated with MR pipeline `2920990981`. Later exact status lookup found successful workflow status `16993760868` on MR pipeline `2921470483` at `38fdcd17cc2e3a29e77a1424a4d944935414f6db`, while its separate external branch pipeline carried a distinct running status. CircleCI job logs/config revision were not inspectable, and cache reuse/timing/credits remain unmeasured. The current all-branch routing change is not hosted-proven.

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
