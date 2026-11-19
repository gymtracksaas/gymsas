# Gymtrack first production release

**Status:** Proposed specification for implementation and review.

## What done looks like

A reviewed release merges from `develop` to protected `main`. CircleCI validates the exact merged commit. A release owner then stages the Gymtrack web and API builds privately, verifies them against the single PROD Supabase project, and puts those builds on the production domains. The team can sign in and complete a short smoke test on the real website while customer access stays closed.

The team has accepted DEV. This milestone uses existing CI and adds production release controls and hosted smoke. Customer admission, a public launch, and unattended publishing belong to later work.

## Starting point

The branch check used for this design found `develop` at `30257d45` and `main` at `29babd29`. These are reference revisions. Select the candidate from live GitLab when execution starts.

- CircleCI already defines validation for `main` in the current application candidate. GitLab consumes external status. The current candidate has no active application deployment job. The old `main` production job contains a placeholder for deployment. [CI and merge rules](agents/git-ci-shipping.md) · [Delivery status](simple-delivery.md)
- Gymtrack web and API are separate Vercel projects. PRODUCTION settings, publishing routes, and access protection must be verified separately on each.
- The separate GitHub SOPS repository owns managed configuration. The app registry marks the PROD Supabase mapping unverified. There is one PROD database shared by the staged and served API whenever both use PROD. [Environment registry](environments.json) · [Configuration and delivery](simple-delivery.md)

## 1. Prepare the release controls

The release owner records the web and API project IDs and domains, PROD Supabase project identity, config revision, applied migration state, and existing domain targets. Record whether this is a first release with no eligible previous builds.

- Verify GitLab prevents direct release pushes and that its selected release-MR pipeline reflects the required CircleCI checks. A missing, failed, skipped, or stale check blocks the release. Confirm independent review is tied to the exact MR source SHA.
- Both app configurations disable Git-triggered deployment from `main`. Verify that each Vercel project uses its app configuration. Before the first release merge, independently disable automatic assignment of production domains on both projects. This protects the domains even if the existing project configuration has yet to pick up the repository change. Inspect deploy hooks and config workflows for competing publishing paths. Leave existing DEV delivery in place. Verify the controls with an authorized rehearsal before the release merge. [Vercel Git settings](https://vercel.com/docs/project-configuration/git-configuration) · [Staged promotion](https://vercel.com/docs/deployments/promoting-a-deployment)
- Protect `prod-v*` tags and restrict creation to authorized release operators. The tag identifies the approved commit. The release rehearsal must show that neither action starts a production deploy or moves a domain. Never move a release tag. A corrected candidate gets a new tag. [GitLab protected tags](https://docs.gitlab.com/user/project/protected_tags/)
- Prove team-only access on the generated deployment URLs **and** production domains for the first release. Test both web and direct API access with an authorized team session and with no authorization. Vercel Authentication with All Deployments protection covers the real domains and is available on all plans. Standard Protection excludes production domains. If that protection is unavailable, establish and verify an equivalent restriction before publishing. [Vercel deployment protection](https://vercel.com/docs/deployment-protection)
- Verify the PROD config source and what will actually be used at build and runtime. Confirm distinct DEV and PROD targets, PROD Auth callbacks, API origin and CORS, and a restricted database runtime role. Give migration credentials only to the migration operator. Keep the API protection bypass in trusted web server configuration. Keep both out of browser code and release records. [Database security](agents/database-security.md) · [Delivery configuration](simple-delivery.md)

## 2. Merge and identify the exact release

1. Review the complete diff to `main`, including SQL, production settings, and changes that affect deployment. Attach the relevant DEV acceptance and the CircleCI evidence for the exact MR source. Resolve any change that invalidates that acceptance.
2. Merge the reviewed MR. Confirm that production domains still point to their recorded targets.
3. Wait for successful protected CircleCI validation for the resulting `main` SHA. Check the expected job set and commit association using the repository shipping rules.
4. Create the protected tag on that SHA and open the release record. Pin the app SHA, config SHA, expected database starting state, migration order and checksums, and project IDs. The owner runs one release at a time. Before changing SQL, config, or a domain target, verify that the recorded starting state still matches. If it has changed, pause and reconcile.

## 3. Prepare the single PROD database

The owner reconciles the actual migration history and schema with the candidate. If SQL is pending, rehearse the required sequence against the observed baseline in a disposable environment. Verify the available backup or PITR, prove restoration, and record measured recovery time and potential data loss before the first release. For a release with SQL, record the fresh recovery point and confirm the separate authorized migration identity. Use a reviewed PROD procedure. The existing DEV command is restricted to DEV. [Migration guidance](database-migrations.md) · [Supabase backups and PITR](https://supabase.com/docs/guides/platform/backups)

When a version already serves customers, verify that the existing API works with the changed schema and with rows the candidate writes. Apply compatible changes before the code switch and leave removals for a later release after old writers have stopped. Check locks and backfill impact. If a schema change breaks the old app or can block live traffic beyond the agreed window, schedule maintenance and contain writes before applying it.

A private deployment still uses PROD when pointed at PROD. Keep the smoke limited to team-owned test data. Rehearse destructive tests and restores outside PROD. Record migration receipts and verify the result before running any smoke that depends on the new schema.

## 4. Stage and test the web/API pair

1. Create both Vercel builds as staged **Production** deployments from the approved SHA and config. Leave the production domains unassigned to the candidates. Capture both deployment IDs and verify the source and target. Preview promotion can rebuild with different settings. Use the staged Production promotion path for the tested artifacts. [Vercel promotion](https://vercel.com/docs/deployments/promoting-a-deployment)
2. Verify which API the staged web actually calls. A staged website calling the current live API only proves that pairing. The owner must prove the candidate web and candidate API together and retain evidence of the routing used. The existing server API client reads `NEXT_PUBLIC_API_URL` and supports a server-only protection bypass. Confirm how those values are bound before choosing a test route. If the final web configuration points to the stable API domain and no approved private route reaches the candidate API with that same configuration, a differently configured web build proves only the rehearsal. Pause the release until the owner can prove the intended pairing before promotion or explicitly approves a revised team-only sequencing plan with equivalent containment and verification. [Web API client](../apps/web/src/lib/api/server-api.ts)
3. With a team account, sign in, open the test gym, add a synthetic member and reload to verify it persisted. If the release changes membership or payment recording, smoke the affected path with owned fixtures too. Confirm unauthorized access is denied and observe errors during the smoke.

## 5. Publish and verify

The release owner compares the current domain targets with the release record and promotes the approved deployment IDs. Web and API move separately. For the first release, keep the production domains team-only while both move. When customers already have a live version, switch API first only if the old web, including an already-open tab, works with it. Then switch web. If no compatible order exists, use the reviewed maintenance procedure.

Check both production domains against the recorded deployment IDs. Repeat sign-in and the short workflow using the real address, verify access still requires team authorization, and inspect web/API errors. Record the outcome as complete when both domains serve the approved pair and team-only access and smoke pass.

## If a step fails

| Failure | What the release owner does |
|---|---|
| CI, build or staged smoke fails | Stop before promotion. Verify the live domains stayed put. If SQL ran, check that any existing live API still works against the resulting schema. |
| Only one domain moved or the live smoke fails | Pause. Record which builds actually serve traffic. Restore the previous compatible web/API combination if its config and credentials still work against the current schema and data. Verify both domains and repeat the smoke. |
| First release fails and no previous build exists | Keep access restricted or use the rehearsed maintenance path. Stop affected writes and deploy a reviewed correction through the same gates. |
| Migration result is uncertain | Stop affected writes. Inspect the migration history, schema, and last successful step before deciding whether to resume or fix forward. |
| Data corruption or tenant isolation failure | Close affected access, stop writes and preserve evidence. Assess the affected records before deciding on repair or restore. If restoring PROD, record the downtime and how later writes will be reconciled. |

Vercel rollback can restore an earlier deployment and its earlier config. Confirm eligible rollback IDs and compatibility before promotion. Database restore has its own downtime and data-loss implications. Storage objects require separate recovery where used. [Vercel Instant Rollback](https://vercel.com/docs/instant-rollback) · [Supabase restore](https://supabase.com/docs/guides/platform/backups)

## Release record and acceptance

Keep one record per release with the following evidence.

- MR, reviewer, source SHA and CI links, merged `main` SHA and protected CI result, protected tag.
- Config SHA, verified target IDs, migration versions and checksums, recovery point and receipt where applicable.
- Previous and candidate web/API deployment IDs, evidence that merge and tag left production domains untouched, and the actual domain targets after promotion.
- Private and live smoke results, team access checks, release owner, timestamp, decision, and any stop or recovery action.

Implementation is ready for release execution after a rehearsal shows that failed or missing CI blocks publishing, merge and tag leave domains untouched, team-only access works for both projects, and the owner can contain a failure between the two promotions. Live provider settings, rollback targets and the PROD database state still need owner verification. Release execution requires existing authorization for the merge, provider operations, and any PROD SQL.

## Operator guides

- [Main release gate](production/main-release-gate.md)
- [Vercel controls](production/vercel-controls.md)
- [Database release and recovery](production/database-release.md)
- [Team-only production smoke](production/team-smoke.md)
- [Release record](production/release-record.md)
