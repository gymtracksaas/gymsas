# Validation and debugging

Choose checks for the changed boundary. Run the repository's actual scripts, record command and outcome, and separate local proof from hosted acceptance.

| Change | Minimum useful validation |
|---|---|
| Docs or low-impact config description | Link/command/reference review; relevant script checks if executable contracts changed |
| Pure domain logic | Unit tests for behavior and edge cases |
| Web session/routing | Web checks plus browser journeys for changed auth/access path |
| API HTTP contract | API checks and positive/negative HTTP tests |
| Database/auth/RLS/migration | Isolated PostgreSQL and negative tenant/site tests; migration/catalog verification |
| Delivery script or CI | Script tests, current-head pipeline and protected-mode evidence before claiming delivery |

`pnpm check` covers web/API/delivery checks; `pnpm test:database` is separate. Mocks can check routing and response mapping but cannot establish database policy safety. CI's PostgreSQL instance is isolated, not hosted DEV/PROD proof. Use synthetic fixtures; never weaken an assertion or security grant to make a gate green. Keep a pre-existing failure distinct from a regression introduced by your diff. Add tests for a concrete bug, not a prose change that mirrors its own wording.

Reproduce with the exact branch/commit, selected environment, request ID, relevant role and minimal safe inputs. Form one hypothesis, inspect the nearest boundary, change the root cause, rerun the smallest relevant check, then broaden only if evidence requires it. Report what remains unverified.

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
