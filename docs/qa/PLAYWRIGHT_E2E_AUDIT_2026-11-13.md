# Gymtrack Playwright E2E audit and delivery gaps — 2026-11-13

> Historical snapshot: MR !150 added substantial journey coverage after this audit. See the [current E2E guide](../../tests/e2e/README.md) for the current runner and inventory. Recommendations and missing coverage below describe the audited revision, not the current backlog.

## Audit baseline and scope

Repository: `trackgym101/gymsas`, application branch `develop`, audited commit `0d984912261b010aa94bd1c0067bb215ae0dbdb1`. This is a source inspection, not evidence of a live browser run. This document describes implementation coverage and remaining acceptance; it does not certify a deployed version.

Source evidence inspected: `playwright.config.ts`, `package.json`, `tests/e2e/**/*.spec.ts`, `tests/e2e/member-permissions/`, `apps/web/src/app/`, `apps/web/src/proxy.ts`, API customer controllers, `.circleci/config.yml`, `.gitlab/ci/playwright-qa.yml`, `tests/e2e/README.md`, and `docs/agents/testing-debugging.md`.

The existing Playwright runner is pinned at `@playwright/test@1.64.1`, on Node 24.18.x and pnpm 11.15.0. Browser projects cover Chromium desktop, emulated mobile, anonymous API guards, dedicated pre-provisioned accounts, and the disposable Member/Plan browser harness. API `*.e2e-spec.ts` files are **Vitest HTTP tests**, not Playwright browser acceptance.

## What exists, what it proves, and what it does not

| Surface | Existing source implementation | Evidence not yet established |
| --- | --- | --- |
| Landing / Book a Demo | Real browser form, keyboard, validation, same-origin relay error/success simulation | End-to-end hosted delivery and persisted submission from the actual public deployment |
| Authentication / routing | Anonymous login redirects, provider error paths, callback errors, several pre-provisioned account journeys | Hosted Auth recovery, invitation email delivery, expired/reissued credential flows, cross-session revocation |
| Platform Admin | Disposable real API/PostgreSQL application review and rejection journey; restricted non-admin access | Full approval/provisioning, organization activation/suspension and evidence for hosted Admin workflows |
| Members | Disposable PostgreSQL + real API + browser create/edit and custom role read/write/rollout denial | Complete Owner-to-staff lifecycle, list filters, multi-site behavior, stale access after reassignment |
| Plans | Browser granted/denied reads, zero-site reads, disabled rollout, Owner-write denial and outage | Owner plan create/update, persistence, relation handling and all lifecycle transitions |
| Memberships | API HTTP, PostgreSQL security and validation coverage | Browser create/edit/status/validity journey and member/plan relation failures |
| Payments / periods | API HTTP, database/RBAC and calendar coverage | Browser-level periods/payment read, finance co-grant cases and failure recovery |
| Staff / roles | API tests and role/permission contracts | Browser create/reassign/deactivate and custom-role edits, existing-session permission removal, multi-persona conflicts |
| Tenant boundaries | API 401/403 and real DB policies, selected dedicated Owner foreign-tenant read | Full cross-tenant/site browser journeys, stale grants, deep links and denied writes with persisted read-back |
| Delivery | Active CircleCI Member/Plan browser job and independent web/API/database jobs | General browser smoke and dedicated account acceptance on every approved candidate |

The root `.gitlab-ci.yml` intentionally disables native GitLab jobs; `.gitlab/ci/playwright-qa.yml` is standalone and inactive. CircleCI is the active source validation system. Its `member-browser-validation` job invokes `tests/e2e/member-permissions/run.sh` after lint/typecheck and isolated PostgreSQL/Chromium setup. A declared job is not proof of a successful run: exact-SHA workflow/job evidence must be attached separately.

## First implementation slice on this audit branch

- Expand anonymous Chromium desktop/mobile navigation regressions for the protected Admin, staff workspace, role, plan, membership, onboarding and organization-selection surfaces. All must visibly land on the actual sign-in page, even with an attacker-supplied `next` query.
- Expand unauthenticated real-API HTTP guard checks to the customer resource detail endpoints, staff/roles and finance operations, including protected writes. These tests must see 401 before application validation or database access. No business data is written by the unauthenticated requests.
- Preserve the existing harness, Playwright project matchers, report safety settings, fixture contracts and CI configuration. No application, Auth or SQL changes in this slice.
- The tests remain **unexecuted** until a compatible checkout, built candidate, managed services and matching Chromium are available. Do not infer success from a commit or test discovery.

## Recommended implementation order

1. **Complete disposable browser ownership**: reuse the existing local Auth JWKS fixture, isolated PostgreSQL 17 harness and owned API/web processes. Build against its local `NEXT_PUBLIC_*` origins before startup. Establish setup/teardown, idempotent fixture IDs and structured read-back for every new browser journey; never run business writes against shared DEV/PROD.
2. **Owner customer happy path**: create a plan, create a member, attach a membership, edit status, verify validity and membership period records via the real UI and API, reload and verify database-backed persistence. Cover validation and error recovery.
3. **Staff authorization**: dedicated role permutations for members/plans/memberships/periods/payments, missing co-grants, wrong site/tenant, disabled rollout, suspended organization, and revocation/reassignment without a fresh login.
4. **Admin/onboarding**: applicant submission through approval, single-owner provisioning, first site, activation and post-activation dashboard; rejection, duplicate/stale confirmation, suspensions, invitation expiry and reissue. Retain immutable audit and exact transition checks.
5. **Operational QA with real providers**: separate deliberately opt-in, dedicated-fixture tests for hosted Supabase Auth, email and deployed web/API. Do not mock successful provider authentication in this lane; no live-person identities or secrets in artifacts.
6. **Promotion to CI gate**: after local disposable journeys pass and are reviewed, extend CircleCI's existing browser job or add one bounded independent job without duplicating package installation/builds unnecessarily. Preserve all existing validation gates. Expand desktop/mobile runs where justified, keep failure artifacts private and publish only after existing privacy checks.

## Acceptance contract for a complete E2E gate

- Every named critical journey has a user-action assertion, a persisted postcondition or server-authoritative denial, and a negative failure/authorization case. A hidden button alone does not prove 403/RLS.
- Fixtures are isolated and repeatable. Test order, timeouts and retries do not conceal defects; no arbitrary sleeps, blanket `test.skip`, fake successful login, shared production data, manual secret logging or assertion weakening.
- A failed setup, missing credential or missing browser produces a nonzero result for its *required* lane. Optional real-provider lanes are labeled separately and cannot be reported as passed when not run.
- The exact candidate SHA is recorded for browser, isolated DB, API and CI evidence. Verify active CircleCI job identities and checkout SHA before a merge. A protected post-merge validation run is separate from pre-merge proof.
- Test artifacts contain no publishable tokens, passwords, raw traces, screenshots or unreviewed DOM error contexts. Respect the existing artifact checker; failure reports require manual privacy review.
- Do not mark the full-product gate complete until real business journeys and the required CI jobs have actually run successfully. Existing `GYM-88` follow-ups and owner QA checks are not implicitly closed by new source files.

## Current commands

```bash
pnpm qa:preflight
pnpm lint:e2e
pnpm typecheck:e2e
pnpm test:e2e:smoke
bash tests/e2e/member-permissions/run.sh
```

The smoke command requires a correctly built web/API candidate and controlled servers; the Member/Plan runner builds and starts its own loopback stack with disposable PostgreSQL. For real-provider account tests use `pnpm qa:preflight --accounts` followed by `pnpm test:e2e:accounts`, only against a separately approved dedicated fixture environment. Follow the detailed setup and evidence precautions in `tests/e2e/README.md`.

Official Playwright references: https://playwright.dev/docs/best-practices , https://playwright.dev/docs/auth , https://playwright.dev/docs/ci and https://playwright.dev/docs/test-configuration .
