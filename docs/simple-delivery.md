# Simple configuration and migration delivery

The application repository owns the coordinated DEV delivery job and its serialized migration/deployment lock. `gymsas-config` supplies reviewed encrypted configuration and requests delivery; it never applies SQL or deploys Vercel directly. Successful `deliver_dev` plus its `delivery.json` artifact is the evidence of completion.

## Daily workflow

| Change | Developer action | Delivery |
|---|---|---|
| DEV environment value | In gymsas-config: `pnpm config:edit dev web` or `pnpm config:edit dev api`, then MR to config `main` | Config validation requests the app-owned coordinator; it validates, migrates DEV, syncs Preview, builds web/API from one exact application SHA, smoke-checks, and assigns stable aliases |
| PROD environment value | `pnpm config:edit prod web` or `pnpm config:edit prod api`, then MR to config main | Merge prepares a new PROD candidate on app main without deploying DEV; production writes still need recorded agreement and manual delivery |
| SQL schema change | In gymsas: `pnpm db:new add_example`; write SQL; `pnpm db:register`; MR to app `develop` | Reviewed app delivery applies the approved pending SQL range in the serialized DEV job |
| Production release | Merge reviewed develop → main release MR; run `deliver_prod` | Exact successful DEV application/config/migration candidate, separate PROD values, migrations, rebuild, runtime readiness, publish |

No developer copies secret values into Vercel. Do not pass secret values as command arguments. The editor invokes SOPS and updates `variables.json` from the encrypted variable names. New ordinary variables require no synchronizer code changes. Removed variables become explicit `retired` entries so only reviewed managed keys are deleted. Application variables still require the corresponding application implementation. `delivery.json` records the accepted app/config commits, migration range and delivery checks; do not hand-enter transient IDs or treat a green pipeline without this successful receipt as delivery evidence.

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

## Operational safeguards

The app project holds protected, masked deployment and migration credentials,
scoped to their intended environment. `MIGRATION_DATABASE_URL` is
migration-only; the API's `DATABASE_URL` belongs to encrypted runtime config
and must authenticate as restricted `gymtrack_runtime`. SOPS identities,
deployment credentials and config-read credentials stay protected from MR
jobs. The `check_approval` job uses a separate, minimally scoped, masked
read-only `GITLAB_API_TOKEN` in trusted same-project MR pipelines to inspect
approvals; it fails closed unless an independent approval postdates the current
MR head. Config CI validates genuine ciphertext without decrypting it; the
protected app coordinator reads only the selected config revision. Keep
`CORS_ALLOWED_ORIGINS` to exact approved origins, and keep Vercel Preview
protection bypass values server-only.

Protect application `develop`, application `main` and config `main`; feature/MR jobs do not get credentials that can write shared DEV. Disable independent Vercel Git publishing for shared environments so the coordinator remains the deployment boundary. Shared DEV is used by all developers and previews: use synthetic fixtures, coordinate destructive acceptance, and never treat it as isolated per branch.

PROD is independently gated. The target register must mark its identity verified before release. A release requires exact application/config SHAs, approved migration range and three distinct developers' recorded agreements against the same release digest, followed by the protected manual `deliver_prod` action. GitLab Free does not technically enforce those three agreements. See [the controlled release runbook](releases/production.md). A `DATABASE_URL` entry in encrypted config does not create or rotate a PostgreSQL password; runtime credential provisioning remains a separate operator task.

## Failures and recovery

No success artifact is written until migrations, both builds, database-runtime smoke, CORS and both alias assignments complete. Two Vercel projects cannot publish atomically. Config writes and SQL may have succeeded before a later failure; a failure is not a rollback. Stop, inspect the candidate and external state, then retry the pinned candidate as appropriate. A subsequent coordinator refuses a failed/canceled previous delivery unless an operator supplies `GYMTRACK_RECOVERY_JOB_ID` naming that job. This acknowledges investigation; it does not undo previous mutations. Current-head protection can reject a stale retry, in which case review the new candidate before recovery.

Production's manual job is optional for overall main pipeline status. Only the `deliver_prod` job and successful production `delivery.json` prove deployment; a green pipeline alone does not. The former floating-main promotion/tag chain and echo-only deploy job have been removed. Semantic tagging is separate and no longer pretends to deploy.

## Verification and limits

`pnpm check` validates web, API and delivery guards. `validate_database` runs isolated database-security tests in CI; it does not use hosted credentials or require Docker on developer machines. Config tests use a simulated Vercel boundary. Live writes happen only through the authorized app coordinator or separately gated production release, never an MR pipeline.
