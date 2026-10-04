# Simple configuration and migration delivery

## Daily workflow after one-time activation

| Change | Developer action | Delivery |
|---|---|---|
| DEV environment value | In gymsas-config: `pnpm config:edit dev web` or `pnpm config:edit dev api`, then MR to main | Merge requests app CI; validate, migrate DEV, sync Preview, build web/API from one exact application SHA, smoke, assign stable aliases |
| PROD environment value | `pnpm config:edit prod web` or `pnpm config:edit prod api`, then MR to config main | Merge prepares a new PROD candidate on app main without deploying DEV; production writes still need recorded agreement and manual delivery |
| SQL schema change | In gymsas: `pnpm db:new add_example`; write SQL; `pnpm db:register`; MR to develop | Reviewed merge automatically executes pending DEV SQL as part of delivery |
| Production release | Merge reviewed develop → main release MR; run `deliver_prod` | Exact successful DEV application/config/migration candidate, separate PROD values, migrations, rebuild, runtime readiness, publish |

No developer copies secret values into Vercel. Do not pass secret values as command arguments. The editor invokes SOPS and updates `variables.json` from the encrypted variable names. New ordinary variables require no synchronizer code changes. Removed variables become explicit `retired` entries so only reviewed managed keys are deleted. Application variables still require the corresponding application implementation.

SQL stays in this repository. Configuration stays in gymsas-config. DEV rows and Auth users are never copied to PROD. A production build uses production configuration; a DEV build artifact is never promoted to production.

## What is automated and what still needs review

The coordinator is one app job and one GitLab resource group per environment. DEV config changes request that same app pipeline. PROD-only value/declaration changes do not request DEV delivery. The config request job reports the linked app pipeline; request success is not deployment success. It freezes the latest protected config main SHA and the validated current develop SHA; therefore a config change also delivers reviewed application changes already merged into develop. The chosen SHAs, SQL checksums and release digest are emitted as secret-free artifacts, not manually typed.

Migration registration copies a per-version catalog expectation for each new migration, computes checksums, refuses editing/removing registered SQL, and checks new names are after the registered range. CI compares all historical SQL bytes against the MR merge base. Each live migration prefix selects its own catalog/policy snapshot under scripts/db/catalogs; old and new schema expectations do not conflict. Explicit catalog and RLS expectations remain reviewed data: schema-changing migrations must update those expectations and isolated integration fixtures. Automatic snapshot blessing would hide security regressions. This change does not implement a general schema snapshot generator.

Forward-compatible migrations can use the normal path. Destructive/data-rewriting work needs a separately reviewed maintenance procedure; the system does not claim that a SQL keyword scan proves safety. Database rollback is never automatic.

## Release agreement (existing three-developer rule)

After DEV acceptance, `prepare_prod` on main automatically freezes the production candidate and prints:

`release-approve <digest>`

The three configured developers each post that exact line as a note on the referenced develop → main release MR (it may already be merged). The digest binds app SHA, config SHA and ordered migration checksums. `release-revoke <digest>` revokes that person's agreement. Production reads authenticated GitLab note authors, supports pagination, and requires all three distinct configured IDs. This implements the existing agreement rule without paid GitLab approval features. Ordinary MR independent approval remains in place.

`prepare_prod` selects the latest successful coordinated DEV receipt whose source tree matches main exactly. This also permits a PROD-only config release after develop has moved ahead. It can advance the config SHA when a full repository tree comparison proves that only PROD ciphertext or PROD sections of the declarations/targets/recipients changed. Shared delivery implementation and DEV changes require fresh DEV acceptance. `deliver_prod` consumes this frozen pipeline artifact, never floating config main. If shared DEV configuration or delivery implementation changed after acceptance, produce and review fresh DEV acceptance first. Candidate selection is automatic; there is no manual SHA entry. Do not squash the release MR: its source head and resulting main commit must remain traceable.

## One-time activation — separate from merging these MRs

1. Merge both linked implementation MRs with `GYMTRACK_DELIVERY_ENABLED` unset/false. Existing manual DEV migration and legacy DEV config delivery remain available. Do not add newly managed DATABASE_URL or extra recipients until coordinated delivery is enabled.
2. Configure app project protected/masked credentials scoped to `dev` and separately `production`: `MIGRATION_DATABASE_URL`, `SOPS_AGE_KEY`, `VERCEL_TOKEN`, `GITLAB_CONFIG_READ_TOKEN` (read_repository access to config), and `GITLAB_API_TOKEN` (read_api on both repositories). MR approval uses the existing separate read-only MR token exposure policy; never expose deployment credentials to MR jobs. Explicitly allow the config project to trigger the app project with CI_JOB_TOKEN.
3. Set protected `GYMTRACK_RELEASE_REVIEWERS` to the JSON array of the three real numeric GitLab user IDs. Ensure ordinary MR approvals reset when source commits change. Protect develop, main and config main; disallow direct unreviewed pushes.
4. Disable Vercel Git automatic deployments for shared develop/main before activation, and set `autoAssignCustomDomains=false` on both exact projects. Verify via the dashboard that an app push cannot publish either shared environment independently. The coordinator checks project identity, linked GitLab project and disabled automatic domain assignment before database writes. The Git deployment switch still requires an operator verification; project metadata alone is not a complete bypass audit.
5. Drain existing legacy config/migration jobs before switching. Set `GYMTRACK_DELIVERY_ENABLED=true` in both repositories together. Do not run mixed legacy/coordinated delivery. Exercise DEV with a harmless config change and confirm exact SHA, database readiness, CORS and both aliases. A failed job must not be treated as delivered.
6. For PROD, independently verify `docs/environments.json` pooler hostname and `scripts/db/prod-creator.json` current_user/session_user, PostgreSQL version, non-superuser CREATEROLE and bootstrap grantor. The corrected intended reference is `jxjdgoleefgdqlfpjsji`; correction alone is not verification. Leave `verified:false` until read-only evidence is reviewed.
7. In config, register separate public PROD age recipients, encrypt both real PROD files with config:edit, verify PROD Supabase identity and exact domains in targets.json. Provision the restricted `gymtrack_runtime` login/password separately; migrations create its restrictions but never embed passwords. Ensure API DATABASE_URL matches that credential. Rehearse empty-PROD bootstrap before customer data, including this initial runtime credential provisioning step. Only then enable protected `GYMTRACK_PROD_ENABLED=true` in both repositories.

Initial empty bootstrap is supported by the verifier only when the application schemas/tables/runtime role are absent. An existing unknown history, dirty bootstrap, wrong creator or target remains blocked. Automatic runtime password provisioning is intentionally not included: adding DATABASE_URL to config does not rotate the PostgreSQL password.

## Failures and recovery

No success artifact is written until migrations, both builds, database-runtime smoke, CORS and both alias assignments complete. Two Vercel projects cannot publish atomically. Config writes and SQL may have succeeded before a later failure; a failure is not a rollback. Stop, inspect the candidate and external state, then retry the pinned candidate as appropriate. A subsequent coordinator refuses a failed/canceled previous delivery unless an operator supplies `GYMTRACK_RECOVERY_JOB_ID` naming that job. This acknowledges investigation; it does not undo previous mutations. Current-head protection can reject a stale retry, in which case review the new candidate before recovery.

Production's manual job is optional for overall main pipeline status. Only the `deliver_prod` job and successful production `delivery.json` prove deployment; a green pipeline alone does not. The former floating-main promotion/tag chain and echo-only deploy job have been removed. Semantic tagging is separate and no longer pretends to deploy.

## Verification and limits

`pnpm check` validates web, API and delivery guards. `validate_database` adds an isolated PostgreSQL 16 security test gate in GitLab CI (no hosted credentials, no Docker requirement on developer machines). New config tests use a simulated Vercel boundary and prove preflight ordering, exact SHA checks, scope separation and no publication after failure. Live Vercel/PROD operations are not performed by this implementation MR. Real provider credentials, domain settings, production creator evidence and a first coordinated deployment remain operational acceptance requirements.

## Local DEV migration testing

Use `pnpm db:apply:dev` to apply registered migrations from an interactive local terminal without pushing test commits. Coordinate shared DEV changes, supply the approved migration credential outside Git, and register SQL plus expected catalogs first. See [manual DEV application](database-migrations.md#manual-dev-application). Local and CI migration applications share a database lock. Merge the exact applied files into `develop`; production continues through the authorized release job and its three recorded agreements.
