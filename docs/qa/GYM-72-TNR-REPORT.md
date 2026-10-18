# GYM-72 regression and architectural acceptance report

Evidence date: 17 October 2026 UTC. Verdict: **BLOCKED — INSUFFICIENT TEST EVIDENCE**
for full user-journey certification/merge authorization; architecture is reviewable.

## Candidate, scope and requirements

- MR under test: [!82](https://gitlab.com/trackgym101/gymsas/-/merge_requests/82),
  exact source SHA `94d739aeb570ad2e8d9ca45265f392a77c270f9f` after the round-2
  factual corrections; the original QA evidence was captured against `825daccd5120c605191e17ef11229a2f12ed133f`.
- Target `origin/develop`: `16bc1f9e6b0d4a7c7e67539a805f65108b792f13` at inspection.
  MR has docs-only commits and one changed file: the [architecture contract](../architecture/sprint2-organization-onboarding-lifecycle.md).
  No application, SQL or Auth-setting change in that MR.
- QA branch: `test/72-playwright-regression`, created from the MR head and now
  merging the corrected `94d739a` contract so the inherited document is not stale.
  This separate branch adds test infrastructure, six isolated lifecycle tests and
  this report; the original document/branch/MR is not modified. Application source
  and migration bytes are unchanged from the MR under test.
- Sources: complete [GYM-72](https://linear.app/egawilldoit/issue/GYM-72),
  [GYM-71](https://linear.app/egawilldoit/issue/GYM-71), their available comments,
  [approved Round 1 decision index](https://linear.app/egawilldoit/document/gymtrack-sprint-2-round-1-confirmed-decisions-q1-q14-b36a036e188a),
  MR description/commit/diff/discussions, current source, SQL, tests and CI rules.
  The complete original 45 KB decision artifact is not present; the Linear index
  explicitly disclaims a byte-for-byte copy. No missing decision was invented.
- MR discussions contain automated Linear/Vercel/Sonar comments, not independent
  architectural approval. A Sonar comment reports a passing gate; exact-head
  analysis attribution was not independently established through its authenticated
  diagnostic and is not certified here.

## Environment and counting rules

Windows/PowerShell, Node 24.18.0, pnpm 11.15.0, Playwright Test 1.64.1, Chromium
desktop and Pixel 7 viewport. Final browser run used candidate production builds
served locally at loopback web port 3220/API port 3221. Supabase configuration
comes from existing ignored app env, never copied to evidence. `pnpm build:web`
must run with `NEXT_PUBLIC_SUPABASE_URL`, `NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY`
and `NEXT_PUBLIC_API_URL` present: Next.js inlines `NEXT_PUBLIC_*` into the
browser bundle at build time, and with the URL or key missing the login form
throws before any provider request, so the four simulated provider-error cases
fail with `intercepted === 0`. Real account tests were not run: the user confirmed
no dedicated QA account set exists.

Anonymous requests reach the actual Nest server; no authenticated business write
was made to shared DEV. The isolated SQL suites use PostgreSQL 17.11, synthetic
Auth rows and the actual restricted `gymtrack_runtime` login. They are real DB/API
integration proof, not live Supabase login/mail/browser acceptance. Guard-mocked
HTTP/unit tests are identified separately and cannot substitute for RLS.

Final successful test runs below count distinct test cases once; interrupted
setup attempts and corrected test-authoring failures are recorded separately.
The 11 account skips are **BLOCKED**, not PASS. Five optional script tests skipped
by `pnpm check` were subsequently executed separately with isolated PostgreSQL.

| Executed gate                                                              | Actual result                            | Evidence / boundary                                                                                                                                                                                                                                                                                          |
| -------------------------------------------------------------------------- | ---------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `pnpm install --frozen-lockfile`                                           | PASS                                     | Final workspace installation, no package upgrades; Playwright adds its required packages/Next optional peer resolution                                                                                                                                                                                       |
| `pnpm check`                                                               | PASS, exit 0                             | 561 web tests; 285 API unit tests; 26 HTTP harness tests; 126 script tests; lint/types/build/contract pass; 5 optional SQL cases initially skipped                                                                                                                                                           |
| Existing database config excluding `database-security.integration.test.ts` | PASS: 134 / 134, seven files             | Real isolated PG; command uses existing config and explicit exclusion, not a claim the whole database gate passed                                                                                                                                                                                            |
| `node --test scripts/db/customer-database.test.mjs` with isolated binaries | PASS: 5 / 5                              | Catalog, cross-tenant/site access, permitted/denied writes, composite FKs, suspension/revocation                                                                                                                                                                                                             |
| New `qa72-lifecycle.integration.test.ts` with existing database config     | PASS: 6 / 6                              | Readiness, one-Owner index, independent-connection activation race/audit, Owner/foreign site INSERT denial, direct reactivation denial                                                                                                                                                                       |
| Final `pnpm test:e2e` against independently managed servers                | PASS: 28; BLOCKED/skipped: 11; failed: 0 | 14 browser cases across desktop/mobile, including 4 simulated provider-error cases; 14 real anonymous/malformed-token API checks; retries 0                                                                                                                                                                  |
| `pnpm test:e2e:accounts`                                                   | BLOCKED, nonzero preflight               | Missing dedicated personas/orgs, Supabase QA variables and explicit dedicated-environment opt-in; no Auth request issued                                                                                                                                                                                     |
| `pnpm typecheck:e2e`, QA lint, API typecheck/lint                          | PASS                                     | Dedicated TypeScript config; existing unrelated sort-comparator warning remains in member integration test                                                                                                                                                                                                   |
| Prettier, links and diff checks                                            | PASS                                     | QA/config/report formatting, relative references, no conflict markers or generated artifacts staged                                                                                                                                                                                                          |
| Artifact privacy check on final browser report                             | PASS: four files                         | No unreviewed captures/media; failed-run artifacts are withheld from automatic publication                                                                                                                                                                                                                   |
| Full `scripts/db/test-isolated.sh`                                         | BLOCKED locally                          | Git Bash/Windows socket-cluster startup failed before the security suite. The launcher also runs the 140 already-counted DB cases; only its 22 `database-security.integration.test.ts` cases are uncounted. That suite additionally needs PostgreSQL 17, because `pg17CreatorFixture` pins `serverMajor: 17` |

**Final executed total: 1,171 passed, 0 failed.** This comprises 998 tests from
`pnpm check`, 134 existing DB cases, five SQL script cases, six additional lifecycle
cases and 28 Playwright cases. **33 blocked executable cases** remain: 11 account
cases and 22 full security-suite cases unavailable through the local launcher.
These are case counts, not a claim that all requested requirements are implemented.

## Independent re-verification (review round 2)

A second reviewer re-ran the same gates on Linux with Node 24.18.0, pnpm 11.15.0
and **PostgreSQL 16** (no PG17 binaries on that host), against the branch head
that merges the corrected architecture contract. Reproduced: `pnpm check` exit 0
(561 web, 285 API unit, 26 HTTP harness, 126 script pass / 5 skipped); the 7-file
DB subset 134/134; `customer-database.test.mjs` 5/5; `qa72-lifecycle` 6/6; and
`pnpm test:e2e` 28 passed / 11 skipped / 0 failed (build-time `NEXT_PUBLIC_*` set,
see above). `scripts/db/test-isolated.sh` on PG16 gives `Test Files 1 failed |
8 passed (9)`, `Tests 140 passed | 22 skipped (162)`, with
`AssertionError: Unsupported PostgreSQL version` (`16 !== 17`). That confirms the
22-case security suite is **BLOCKED (needs PG17)**, never PASS, and that the 140
remaining DB cases are green. The claim-by-claim reconciliation lives in the
round-2 review artifact, not in this author report.

## GYM-72 architecture traceability

| Requirement                                            | Expected behavior                                                     | Test/review ID | Type                                           | Evidence and verdict                                                                                                  |
| ------------------------------------------------------ | --------------------------------------------------------------------- | -------------- | ---------------------------------------------- | --------------------------------------------------------------------------------------------------------------------- |
| Actors/states/operations/failure/retry                 | Explicit lifecycle without one artificial combined DB status          | ARCH-01        | Source-backed document review                  | Sections A/B, T1–T13: PASS specification; D1/D2 approval OPEN                                                         |
| Current versus approved target                         | Resolve Admin-site/activation deadlock; reuse existing infrastructure | ARCH-02        | Source/diff review + ORG-04                    | Existing Admin-only site creation and real readiness tests agree with section A; PASS; no reset/migration             |
| Owner zero-site bootstrap                              | Narrow setup capability, no normal business grant                     | ARCH-03        | Contract review + SITE-03/04 negative DB tests | Section C specifies layers/locking/RLS; current Owner INSERT denied; future allow path NOT IMPLEMENTED / OUT OF SCOPE |
| No unapproved/wrong-Owner/suspended operational bypass | Verified identity, live membership, tenant/lifecycle checks           | ARCH-04        | Contract review + isolated denial tests        | C/E/F specify invariants; existing denied reads/writes tested; new approval/credential enforcement OUT OF SCOPE       |
| Unagreed site/activation choices explicit              | No invented fields, actor, scheduling or duplicates                   | ARCH-05        | Decision-register review                       | H D2–D11: OPEN; owner/security approval required before implementation                                                |
| Auditable, concurrent, compatible design               | Testable recovery/race/cutover cases                                  | ARCH-06        | E/F/G review + six lifecycle tests             | PASS specification; external Auth/mail recovery is future contract, not tested delivered behavior                     |
| GYM-33 hosted acceptance note                          | Additional Sprint 2 journey required                                  | ARCH-07        | Delivery review                                | G explicitly requires GYM-88 and separates GYM-33/GYM-44 evidence: PASS                                               |

Architecture delivery is substantially covered **as a design proposal**. GYM-72 is
not closed as an approved implementation-ready product gate while listed choices
and independent final-SHA review remain unresolved.

## Existing-behavior and requested scenario matrix

PASS below is limited to the named layer. A passing isolated or simulated check
does not imply a successful hosted browser/login journey. The IDs follow the
request; tests intentionally cover groups where one meaningful boundary proves
several requirements, without inventing tests for missing endpoints.

| Requirement | Expected current behavior                        | Test ID / evidence                                                             | Type                           | Verdict / limitation                                                                       |
| ----------- | ------------------------------------------------ | ------------------------------------------------------------------------------ | ------------------------------ | ------------------------------------------------------------------------------------------ |
| AUTH-01     | Existing Owner signs in                          | Account OWNER case                                                             | Real Auth/browser              | BLOCKED: no dedicated credentials                                                          |
| AUTH-02     | Failed login rejected                            | Provider 400 alert/re-enable assertion, both viewports                         | Simulated error only           | PASS error handling; actual invalid-account provider acceptance unverified                 |
| AUTH-03     | Existing Manager signs in                        | Account MANAGER case                                                           | Real Auth/browser              | BLOCKED                                                                                    |
| AUTH-04     | Anonymous dashboard denied                       | Anonymous redirect test                                                        | Real browser                   | PASS                                                                                       |
| AUTH-05     | Logout prevents re-entry                         | Account logout case                                                            | Real Auth/browser              | BLOCKED; JWT immediate revocation is not claimed                                           |
| AUTH-06     | Existing reset path preserved                    | Auth route/code inventory                                                      | Source                         | NOT IMPLEMENTED in candidate; no invented reset URL tested                                 |
| AUTH-07     | Invalid callback safe                            | Missing-code/injected-error callback check; existing callback unit tests       | Real browser + unit            | PASS negative path; successful provider callback still unverified                          |
| AUTH-08     | Provisioning Owner sees awaiting activation      | Account PROVISIONING_OWNER case; current context source                        | Real Auth/browser              | BLOCKED browser; future first-site route OUT OF SCOPE                                      |
| AUTH-09     | Suspended operations restricted                  | Existing Member/Plan/Membership/payment DB suites                              | Real DB/API                    | PASS isolated writes/reads; authenticated browser BLOCKED                                  |
| AUTH-10     | Generic errors, no provider detail               | Provider 400/429 alert and leak-marker assertions                              | Simulated error                | PASS within this boundary                                                                  |
| AUTH-11     | 429 recovers without quota exhaustion            | Intercepted 429 on token endpoint                                              | Simulated error                | PASS; current generic wording does not explain rate limiting                               |
| ORG-01      | Existing active Owner scope retained             | Member/Plan/Membership real DB suites                                          | Real DB/API                    | PASS isolated; live login BLOCKED                                                          |
| ORG-02      | Provisioning ordinary writes denied              | Customer scope and Member API provisioning cases                               | Real DB/API                    | PASS existing domain writes; no cash POST exists                                           |
| ORG-03      | No operational scope invented from missing sites | Workspace/context unit tests; zero-site Manager real SQL                       | Unit + real DB                 | PASS scoped current rules; zero-site Owner browser BLOCKED                                 |
| ORG-04      | Site and Owner readiness required                | New lifecycle cases: zero sites; site without Owner                            | Real DB/service                | PASS; state remains provisioning                                                           |
| ORG-05      | Second active Owner rejected                     | New duplicate-Owner SQL case                                                   | Real DB constraint             | PASS at-most-one invariant; full Sprint 2 protected-Owner lifecycle NOT IMPLEMENTED        |
| ORG-06      | Suspension restrictions retained                 | New direct-reactivation denial; existing suspended DB tests                    | Real DB/API                    | PASS                                                                                       |
| ORG-07      | Wrong tenant cannot read/change state            | Existing tenant isolation; new wrong-Owner site INSERT                         | Real DB/API                    | PASS isolated; account cross-tenant test BLOCKED                                           |
| ORG-08      | Non-authorized lifecycle invocation denied       | Actual anonymous lifecycle POSTs; existing Admin HTTP guard harness            | Real API + mocked-role HTTP    | PASS those paths; live non-Admin Auth fixture BLOCKED                                      |
| ORG-09      | Duplicate activation safe                        | Two independent runtime clients; exactly one activation and audit              | Real DB/service                | PASS; losing legacy call conflicts                                                         |
| ORG-10      | Existing lifecycle routes preserved              | Actual route 401s + existing HTTP contract tests                               | Real API + HTTP harness        | PASS negative/contracts; no route renaming                                                 |
| SITE-01     | New approved Owner reaches first-site setup      | Contract C/G; no bootstrap route today                                         | Source/design                  | OUT OF SCOPE / NOT IMPLEMENTED: GYM-79/80                                                  |
| SITE-02     | New first-site action shown correctly            | Current no-sites remains Manager recovery                                      | Source/design                  | OUT OF SCOPE / NOT IMPLEMENTED for Owner bootstrap                                         |
| SITE-03     | Wrong role cannot create site                    | New Owner site INSERT denial + anonymous site POST                             | Real DB/API                    | PASS existing restrictions; new bootstrap capability absent                                |
| SITE-04     | Foreign Owner cannot create site                 | New foreign Owner SQL INSERT denial                                            | Real DB                        | PASS current restriction                                                                   |
| SITE-05     | New bootstrap form validation                    | No implemented bootstrap command                                               | Source/design                  | OUT OF SCOPE / NOT IMPLEMENTED: GYM-80; fields OPEN                                        |
| SITE-06     | Bootstrap site creates agreed transition         | Activation actor/trigger OPEN                                                  | Source/design                  | OUT OF SCOPE / NOT IMPLEMENTED                                                             |
| SITE-07     | Bootstrap retry does not duplicate               | Receipt/lock contract only                                                     | Source/design                  | OUT OF SCOPE / NOT IMPLEMENTED                                                             |
| SITE-08     | Suspended Owner cannot bootstrap                 | New Owner site policy does not exist                                           | Source/design                  | OUT OF SCOPE / NOT IMPLEMENTED; ordinary suspension tested separately                      |
| SITE-09     | Bootstrap does not grant business operations     | No bootstrap capability today                                                  | Source/design                  | OUT OF SCOPE / NOT IMPLEMENTED; current provisioning write denial tested as ORG-02         |
| SITE-10     | Existing operational gyms retain behavior        | Existing Member/Plan/Membership/payment DB suites                              | Real DB/API                    | PASS isolated; hosted end-to-end BLOCKED                                                   |
| SEC-01      | Missing/malformed identity denied                | 13 actual protected-route/malformed-bearer checks                              | Real API                       | PASS                                                                                       |
| SEC-02      | Non-Admin cannot invoke Admin operations         | Admin HTTP guard tests; account Owner check                                    | HTTP harness + browser fixture | PASS harness; live account case BLOCKED                                                    |
| SEC-03      | Cross-tenant reads denied                        | Customer/Member/Plan/Membership scoped tests                                   | Real DB/API                    | PASS isolated                                                                              |
| SEC-04      | Cross-tenant writes denied                       | FK/permission and scoped mutation tests                                        | Real DB/API                    | PASS isolated                                                                              |
| SEC-05      | Unassigned sites denied                          | Manager site-scope tests                                                       | Real DB/API                    | PASS                                                                                       |
| SEC-06      | Provisioning business writes denied              | Existing Member/Plan/Membership scoped tests                                   | Real DB/API                    | PASS implemented domain; payment creation HTTP NOT IMPLEMENTED                             |
| SEC-07      | Suspended prohibited mutations denied            | Existing suspended suites + direct org UPDATE denial                           | Real DB/API                    | PASS; legacy Admin provisioning privileges are separate                                    |
| SEC-08      | Owner uniqueness defended                        | New duplicate active-Owner constraint case                                     | Real DB                        | PASS uniqueness only; last-Owner deletion/full protection not certified                    |
| SEC-09      | Backend independent of UI                        | Actual unauthenticated HTTP + restricted-role DB denials                       | Real API/DB                    | PASS                                                                                       |
| SEC-10      | No sensitive artifact publication                | Final successful artifact scan; no captures/state saved                        | QA privacy check               | PASS bounded publication check; account browser/storage certification BLOCKED              |
| SEC-11      | Existing RLS tests pass                          | 134 DB cases + five SQL script tests; full foundation launcher blocked         | Real DB                        | PASS executed subset; 22 foundation/security cases BLOCKED locally                         |
| SEC-12      | Revocation removes current access                | Existing membership/site revocation tests                                      | Real DB/API                    | PASS isolated; real still-valid Supabase browser session BLOCKED                           |
| REG-01      | Existing Owner login                             | OWNER account case                                                             | Real Auth/browser              | BLOCKED                                                                                    |
| REG-02      | Existing Manager login                           | MANAGER account case                                                           | Real Auth/browser              | BLOCKED                                                                                    |
| REG-03      | Admin Lite dashboard                             | ADMIN account case; existing guard harness                                     | Real Auth/browser              | BLOCKED browser; guard harness PASS                                                        |
| REG-04      | Organizations remain accessible                  | Existing tenant/context/domain tests                                           | Real DB/API + source diff      | PASS isolated; original MR changes no application rows/code                                |
| REG-05      | Existing sites preserved                         | Existing seeded-site checks + original diff                                    | Real DB + diff                 | PASS isolated; shared DEV data not modified or exhaustively inventoried                    |
| REG-06      | Customer reads retained                          | Existing Member API DB tests; account read case                                | Real DB/API                    | PASS isolated; account case BLOCKED                                                        |
| REG-07      | Plan reads retained                              | Existing Plan API DB tests; account read case                                  | Real DB/API                    | PASS isolated; account case BLOCKED                                                        |
| REG-08      | Membership reads retained                        | Existing Membership API DB tests; account read case                            | Real DB/API                    | PASS isolated; account case BLOCKED                                                        |
| REG-09      | Callback compatibility                           | Actual invalid callback + existing callback unit tests                         | Browser + unit                 | PASS negative path; successful hosted callback unverified                                  |
| REG-10      | Legacy invitation flow preserved                 | No-token browser recovery + existing invitation unit/HTTP tests                | Browser + harness/source       | PASS tested recovery; real valid-token acceptance in full foundation suite BLOCKED locally |
| REG-11      | Actual prefixes/envelopes retained               | Actual endpoint 401s, OpenAPI check, existing HTTP/DB suites                   | API/contract/DB                | PASS executed contracts; new endpoints not invented                                        |
| REG-12      | No observed loops/hydration errors               | Login, protected redirect, no-sites refresh, invite recovery in both viewports | Real browser                   | PASS covered public paths; authenticated navigation BLOCKED                                |

Seven requested first-site cases (SITE-01/02/05/06/07/08/09) are architectural future
requirements, **OUT OF SCOPE / NOT IMPLEMENTED**, not executable passing tests. Other
absences, notably password recovery and cash-write HTTP, are separately recorded;
they are not regressions introduced by this documentation MR.

## Failures investigated and findings

No application/security regression was verified in the tested scope. This is a
bounded statement, not proof that all existing or future workflows are secure.

| Observation                                                                           | Classification and resolution                                                                                                                                                                        |
| ------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Initial Next ESLint/startup module missing after dependency add                       | Local installation state; `pnpm install --frozen-lockfile` restored links. Final lint/build pass; no application code changed                                                                        |
| Sandbox PostgreSQL `could not create restricted token: error code 87`                 | Environment BLOCKED; same isolated suites passed outside sandbox. No hosted fallback                                                                                                                 |
| Full Git Bash socket-cluster launcher fails to start                                  | Remaining platform blocker; 22 foundation/security cases not executed locally. Do not weaken socket/target guard to make them green                                                                  |
| Windows managed web-server teardown hangs; old port remains busy                      | QA orchestration issue; use separately launched/recorded candidate servers. Final run terminates with exit 0 and isolated report directory                                                           |
| Four authored provider-error tests failed an exact text selector                      | Test defect: the real alert includes `Sign-in failed:` before the generic text. Corrected to assert the complete accessible alert. No application assertion/security rule weakened; final cases PASS |
| 429 uses the same invalid-credentials message                                         | Verified current UX limitation: recovery works and details are hidden, but user is not told to wait. Improvement suggestion, not a regression against an approved requirement                        |
| Password reset, new approval/credential/first-site flow absent                        | NOT IMPLEMENTED baseline/downstream work, not falsely counted as PASS                                                                                                                                |
| Playwright failure context contains password field values even with captures disabled | QA artifact risk observed with synthetic credentials. Failed reports are automatically withheld; successful report passed bounded privacy checks; no raw failure attachment committed/published      |
| Existing API lint comparator warning                                                  | Pre-existing `apps/api/test/member-api.integration.test.ts`; outside the QA/functional changes, not suppressed                                                                                       |

No shared schema modifications, privileged hosted queries, account creation,
destructive shared-data tests, provider quota exhaustion or real credential emails
were performed. No screenshots/traces/storage state/passwords are committed.

Successful reports also contain compressed action metadata. The privacy gate
inspects embedded ZIP entries in memory, not only visible HTML text. A controlled
synthetic-password probe verifies that such metadata blocks publication. Real
account reports may therefore require separate redaction/review even on PASS;
no complete automated PII-redaction capability is claimed. Login/provider errors
are sanitized before they can become runner error messages.

## CI, reports and reproducibility

Original MR pipeline [2959202354](https://gitlab.com/trackgym101/gymsas/-/pipelines/2959202354)
reports **success** on exact SHA/ref `825daccd…` / `feat/72-organization-lifecycle-onboarding`.
GitLab associates it with the MR head, reports `has_conflicts=false` and zero
diverged commits at inspection. Its CircleCI workflow is
[1e4ac37e-7cee-4265-8d43-6d08b73c314a](https://app.circleci.com/workflow/1e4ac37e-7cee-4265-8d43-6d08b73c314a).
The unauthenticated CircleCI API returns 404; independent per-job/config/checkout
inspection is unavailable. The external successful aggregate is recorded as such,
not substituted for hosted acceptance or independently verified job traces.

That success belongs to the pre-correction `825dacc`. The round-2 SHA
`94d739a` has **no observed CI status**: this environment has no GitLab API token
(`glab` returns 401 and `glab mr list` 404 on the private project), so MR comments,
review threads and pipeline state could not be read. Reviewers must confirm
current-head CI association on the merge request itself; no CI claim is made here.

Final local HTML: `.cache/qa72-final/playwright-report/index.html`.
JUnit: `.cache/qa72-final/test-results/junit.xml`.
Machine-readable results: `.cache/qa72-final/test-results/results.json`.
All are ignored/local. Logs from earlier failed/interrupted attempts are also
ignored; only final named evidence supports the totals above.

See [suite instructions](../../tests/e2e/README.md) and
[empty environment example](../../.env.qa.example). QA source includes Chromium,
API, TypeScript and privacy checks; CI job definition is
[the standalone GitLab QA configuration](../../.gitlab/ci/playwright-qa.yml).
It is **not active**: root workflow still disables GitLab native pipelines.
CI-owner agreement on a dedicated invocation/runner and protected fixture variables
is required. No existing CircleCI/security gate was disabled. Hosted preflight
fails closed when environment/accounts are missing. Failed tests remain nonzero;
unreviewed failed-run artifacts are withheld rather than uploaded with credentials.

## Open approvals and final acceptance

- Product/security gates in architecture register D1–D11 remain OPEN, including
  activation actor/trigger, site fields, duplicates, demo wording, rejection,
  provisioning/suspended reads, pre-activation security stop, legacy invitations,
  new-route versioning (D11) and GYM-73 credential expiry/recovery/shared-identity
  choices.
- Dedicated account/browser/mail journeys need approved QA fixtures and environment.
  No actual new password/email/Owner site workflow exists to certify in !82.
- Full foundation/security-suite evidence still needs its supported isolated
  platform or independently inspected current-head CI jobs.
- Independent review of the exact functional MR SHA remains pending; this QA author
  report is not self-approval. No automatic merge or production action is authorized.
- **Merge order:** !82 (`feat/72-organization-lifecycle-onboarding`) must merge
  before !83. This QA branch is stacked on !82 and targets develop; the contract
  commit it inherits is now the corrected round-2 revision, merged from !82. Rebase
  or re-merge and re-check the target again after !82 lands; current cleanliness
  never promises future conflict freedom.

**GYM-72 satisfied?** Its design content is traceable and reviewable; product-gate
closure is **OPEN**, not Done. **Original MR safe to merge?** No merge authorization:
it remains Draft with unresolved decisions, independent review and evidence gaps.

**Final verdict: BLOCKED — INSUFFICIENT TEST EVIDENCE** for complete acceptance.
Architectural review can proceed; future onboarding implementation is not certified.

## Wave-3 re-verification (18 October 2026 UTC, reviewer: Wave 3 Agent A)

This addendum records independent re-verification after MR !82 merged into
`develop`. Earlier sections above remain the original author's evidence and are
not rewritten; where this addendum supersedes them (merge order, target SHA,
CI references) this section owns.

- Branch `test/72-playwright-regression` merged `origin/develop` at
  `57f79613ca505392ed7fab623763c21d43161425` (merge-base is now `develop`
  itself). The inherited GYM-72 architecture document is byte-identical to
  `develop`'s copy; the diff against `develop` is 19 files, QA infrastructure
  only. The "Merge order: !82 must merge before !83" note above is therefore
  completed, not pending.
- `pnpm check` exit 0: web 561/561, API unit 285/285, HTTP harness 26/26,
  script suites 126 passed / 5 skipped (131 total). Executed total from
  `pnpm check`: 998.
- Isolated PostgreSQL subsets on local PostgreSQL 16 (PG17 absent on this
  host): database config excluding `database-security.integration.test.ts`
  140/140 across 8 files (134 pre-existing + 6/6 new
  `qa72-lifecycle.integration.test.ts` when run alone);
  `scripts/db/customer-database.test.mjs` 5/5.
- `scripts/db/test-isolated.sh` locally exits 1 with "Isolated PostgreSQL
  binaries unavailable; real DB gate pending" (it pins
  `/usr/lib/postgresql/17/bin`). CircleCI `database-validation` runs this
  script on `postgres:17.11-bookworm`, so the 22
  `database-security.integration.test.ts` cases (22 `it('...')` by source
  count) do execute in CI, but the job outcome is unreadable from here (no CI
  credential): BLOCKED.
- Playwright against independently launched candidate builds
  (`E2E_ENVIRONMENT=isolated`, loopback 3220/3221): `pnpm test:e2e` 28 passed,
  11 skipped, 0 failed; privacy check passes on 4 files and blocks an injected
  JWT-shaped probe with exit 1. Build without `NEXT_PUBLIC_*` reproduces the
  failure (`expect(intercepted).toBe(1)` fails, login throws before any
  provider request); rebuild with them passes.
- `pnpm test:e2e:accounts` fails closed (nonzero, variable names only, no
  values): the 11 account cases stay BLOCKED — no dedicated fixtures exist and
  none were created. No suite target outside loopback was used.
- The Playwright suite is NOT automatically invoked anywhere: root
  `.gitlab-ci.yml` is entirely `when: never` with no `include:` of
  `.gitlab/ci/playwright-qa.yml` (that file itself only runs on manual web
  pipelines with `GYMTRACK_QA_MODE` set), and CircleCI defines only
  `application-validation` and `database-validation` with no Playwright job.
- A SonarQube reliability finding was reportedly raised on this MR. With no
  Sonar token and no `.config/sonar/sonarqube.env` the rule/file/line cannot
  be retrieved: BLOCKED (no Sonar credential). Substitute: a manual
  reliability review of the new QA code found no shell injection
  (`execFileSync` uses argv, no shell), no arbitrary sleeps (Playwright
  auto-wait + `expect.poll`, retries 0), no absolute paths, no unhandled
  rejections (`allSettled` in the race test; fetch wrapped in try/catch), and
  no test that cannot fail (every spec asserts a behavior that fails when the
  boundary is broken, including `intercepted === 1` guards on the simulated
  error cases). No CI gate was added or modified.
- Re-derived executed total: 998 + 140 + 5 + 28 = **1,171 passed, 0 failed**;
  **33 blocked executable cases** (11 account + 22 PG17 security), plus 5
  optional script skips. Pre-existing versus new are separated above; no suite
  is counted twice (`pnpm check` does not run the database integration files).

Verdict for THIS MR (!83): **READY TO MERGE — QA INFRASTRUCTURE ONLY**.
It delivers the regression harness and evidence; it does not implement or
certify any Sprint 2 onboarding behavior. Full product acceptance (account
journeys, PG17 security job outcome, open D1–D11 design decisions) remains
pending.
