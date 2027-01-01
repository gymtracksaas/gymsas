# SQL migration workflow

This is the current, authoritative guide: the guarded manual premerge DEV procedure plus the owner-controlled PROD release. Independent exact-revision review follows [REVIEW.md](../REVIEW.md); coordinate work through the GitHub issue or pull request per [agents/workflow.md](agents/workflow.md). The only schema history is the ordered SQL under [supabase/migrations](../supabase/migrations/) and its `manifest.json`; Drizzle maps and queries runtime data but owns no second history.

Agents follow [local verification](../AGENTS.md#local-verification). Review SQL, grants, RLS and query paths from source by default. App startup and local database suites require an explicit request. Registering, applying and verifying your own pull request's migration on DEV does not: [standing authorization](../AGENTS.md#standing-authorization) covers it. Keep every migration gate in place.

## Gym export coverage

When adding, dropping or renaming a GymTrack table, update the [gym export inventory](../scripts/db/gym-export.json) with one decision and its reason. Inclusion identifies a source for owner-visible fields only. It grants no access. Keep column allowlists, tenant checks and sensitive field exclusions in the export implementation. Supabase-managed schemas are outside this inventory.

Run `node --test scripts/db/gym-export.test.mjs` against the latest registered catalog. The isolated database suite also compares the inventory with migrated PostgreSQL tables independently of the catalog filters.

## Local application development

Local web and API use shared Supabase DEV Auth and PostgreSQL. No local PostgreSQL, Supabase stack or Docker is required. API runs at `http://localhost:3001`; web at `http://localhost:3000`.

- Install with the pinned Node/pnpm versions and `pnpm install --frozen-lockfile`; follow [agent execution](agents/workflow.md). Do not reinstall before every check or mutate another task's dependency tree.
- Follow [local setup](../README.md#develop-locally) and run `pnpm env:check`. The API and web read their DEV folders in Infisical at startup, or your local env files. Use the same DEV Auth URL and publishable key in both.
- Allow `http://localhost:3000` and `http://localhost:3000/auth/callback` in the existing DEV Auth URL configuration; ask the environment owner if the entry is missing.
- Start `pnpm dev:api` and `pnpm dev:web`; sign in through DEV Auth and make a protected request through web/API. Never call business tables from the browser.
- Use the named-key commands below. Never source, print or commit env files. The API-only `DATABASE_URL` uses transaction mode (port `6543`). `MIGRATION_DATABASE_URL` uses session mode (port `5432`) for advisory locks and stays out of `.env`, `.env.local`, web config and persistent shell profiles.

## Author and apply

Use this procedure for every DEV migration. Do not ask before a step; a failed gate is the only reason to hold. See [PROD releases](#prod-releases-owner-controlled) for production authority.

1. Read the tracker issue/PR, dependencies and active shared-DEV blockers; coordinate the single applied-but-unmerged candidate in the GitHub issue or pull request per [agents/workflow.md](agents/workflow.md).
2. Create SQL with `pnpm db:new <name>`, write forward-only SQL plus application changes, then run `pnpm db:register`. Registration updates `manifest.json` and auto-generates an unpublished catalog snapshot locally with PG 17 when available (seeding a prior catalog fallback when PG 17 is absent locally; real regeneration and CI verification remain required). Review checksums and catalog — registration does not prove correctness. Without local PostgreSQL 17, push the branch and download the `regenerated-catalogs-<run id>` artifact from the `database-validation (suites)` job. Commit only your own unpublished catalog, then let CI check it again.
3. Run relevant local checks, commit and push the candidate. Open/update the pull request and inspect required CI. Risky changes (grants, RLS, destructive changes, heavy locks) need successful isolated database CI and SQL review before application; a new SQL/catalog revision invalidates that evidence. Use [focused checks](agents/testing.md#changed-test-runner-and-focused-checks) while editing.
4. Preview with `pnpm env:run MIGRATION_DATABASE_URL pnpm db:plan:dev`, then apply interactively with `pnpm env:run MIGRATION_DATABASE_URL pnpm db:apply:dev` and enter `APPLY DEV` when prompted ([key lookup](../README.md#use-a-key-the-apps-do-not-load), DEV-only `hlycqcypnlycidpgkkyb`, single `postgres.js` executor, secret-free `migration-dev-receipt.json`). Do not bypass confirmation with `--yes` during routine agent runs. If the plan flags a staged cutover / writer-lock migration, implicit apply refuses to cross it: retire and drain legacy writers first, then apply with an explicit `--through <version>` boundary. Under [standing authorization](../AGENTS.md#standing-authorization) an agent applies its own pull request's migration to the verified DEV target and enters `APPLY DEV` itself; all checks and slot requirements still apply. If another candidate holds the slot, continue with other work until it merges. Preserve each receipt before a later apply replaces it.
5. After applying in DEV, verify `/health/database`, affected success and denial paths with owned synthetic fixtures under restricted `gymtrack_runtime`, and compatibility with the deployed app. The `database-validation` jobs in CI provide the disposable PostgreSQL acceptance. If live shared-DEV runtime verification is blocked or unavailable, find another safe way to run it, and keep the pull request in draft until it passes. The migration user cannot `SET ROLE gymtrack_runtime` on DEV, so verify access through the API's own `DATABASE_URL`. Continue with other work meanwhile, and report the gap at the end. Stop on any failed, timed-out or partial result and inspect live history and catalog before retrying or writing a forward correction. Attach the receipt summary (commit SHA, versions/checksums, DEV target, verification) to the pull request, map it to the exact final pull request SHA if merge changes it, and merge to `develop` only after the verification gate and other merge requirements are satisfied. The merge records the applied migration without reapplying it.

### Risk policy and MR evidence

Use the [standard pull request template](../.github/pull_request_template.md) to record migration ownership, versions/checksums, receipt and compatibility evidence. This is a team review policy, not an enforced gate: the DEV command cannot infer SQL risk or check a remote CI approval, and the [production check](production/database-release.md#review-risky-sql) finds only some risks. It does not see grants, RLS or locks.

- **Routine compatible:** small additive changes reviewed to preserve supported app versions; follow steps 1–5.
- **Risky:** grants/RLS, destructive changes, data rewrites or DDL with material locks; push a draft pull request first, obtain isolated database CI and SQL review, then apply under the agreed compatibility/recovery plan. The author's own SQL review counts, recorded in the pull request. Destroying shared DEV data that you did not create stays with the owner: ship an additive version instead.
- **No SQL change:** API/web-only work applies no migration; business-table API changes still require database acceptance in CI.

## Profile photo storage

The profile-photo migration `20261225100557` adds `app.customers.photo_version`, `private.account_photos` and a restrictive `storage.objects` policy that blocks direct client access to the `gymtrack-profile-photos` bucket even beside a broader permissive policy. It does not create the bucket, because Supabase manages Storage records through the Storage API. For each environment:

1. Apply the migration before the API is deployed. Every workspace and member read uses the new columns, so an API deployed first fails.
2. Run `node --env-file=<env file> scripts/db/profile-photo-bucket.mjs --apply <Supabase host>`. It creates or corrects the private bucket (`image/webp`, 50 000 bytes). `--check` only reports. `SUPABASE_URL` must use HTTPS, except on a loopback host.
3. Confirm that the API has `SUPABASE_SECRET_KEY`, and that a signed-in client cannot read the bucket directly.

On DEV, finish these steps before the merge deploys the API. On PROD, the [automated release](production/rollout.md#steps-outside-the-job) does step 1 and deploys the API in one run, so steps 2 and 3 follow once it is live. Creating the PROD bucket needs the owner's authorization for that change. No release check looks for the bucket: run `--check` and record the result.

A missing bucket or key makes photo writes answer 503 and does not affect other features. The isolated PostgreSQL fixture models only the Storage catalog that the policy needs.

## Import draft cleanup

The member-import migration `20261229020000` creates `private.purge_expired_member_import_drafts()`, a `SECURITY DEFINER` function with a fixed `search_path` that deletes expired `draft` records in bounded `SKIP LOCKED` batches across every gym and returns only a row count. Browser roles and `gymtrack_runtime` cannot execute it. No scheduled caller is connected yet. Creating a draft also opportunistically purges expired drafts for that gym, and only rows with status `draft` can expire; importing, imported or cancelled drafts are never removed by expiry.

The follow-up migration `20261229040000` expands confirmed imports without rewriting existing drafts or rows. It adds confirmation/result counters and a run lease to `app.member_import_drafts`, and adds row outcome, refusal reason and a member link (foreign key and unique partial index) to `app.member_import_rows`. It adds no grant on `app.customers`: the database still generates member IDs, and each group links rows to new members through the order of their member codes. The migration itself runs with `lock_timeout = '5s'` and `statement_timeout = '30s'`.

It also creates `private.purge_expired_member_import_rows()`, another `SECURITY DEFINER` function with a fixed `search_path` and no browser or runtime grant. It deletes rows of confirmed `importing` or `imported` drafts older than 7 days in 1,000-row `FOR UPDATE OF draft, import_row SKIP LOCKED` batches when no lease is active, keeping every draft counter and leaving the draft record in place. Expired result reads and writes purge opportunistically; no scheduled caller is connected yet.

Import confirmation and each member group acquire advisory transaction locks `230026` then `230031`, the same order as member and admin writes, so duplicate and place checks serialize with concurrent member creation. `private.enforce_member_limit()` takes `230031` per row.

## Setup checklist

The additive migration `20261229050000` creates `app.organization_setup_checklists` with one row per organization (`organization_id`, `hidden`, `skipped_staff`, `updated_at`). It backfills one hidden row for every existing organization while holding `LOCK TABLE app.organizations IN SHARE ROW EXCLUSIVE MODE`, with `lock_timeout = '5s'` and `statement_timeout = '30s'`. Organizations created after the migration have no row and start with the checklist visible.

The table enables and forces RLS. Its restrictive credential-gate policy and Owner-only select/insert/update policies limit access to active Owners of the same organization; `gymtrack_runtime` holds only column-scoped `SELECT (organization_id, hidden, skipped_staff)`, `INSERT (organization_id, hidden, skipped_staff)` and `UPDATE (hidden, skipped_staff, updated_at)` grants. No existing table grants change.

The migration is backward-compatible with the old web. The API adds an optional `setupChecklist` line to the existing dashboard stream and `PATCH /setup-checklist`; deploy the API before the web. Old web ignores the extra stream line, and new web treats a missing line as no checklist. Hidden summaries and non-Owner dashboards keep their previous statement counts; a visible Owner checklist adds one bounded statement.

## Offers

The additive migration `20261230233000` creates `app.offers` and `app.offer_plans` and adds `skipped_offers` (default `false`) to `app.organization_setup_checklists`. Both tables force RLS: staff of the gym read, only the Owner of an active gym writes. Foreign keys on `(organization_id, id)` keep an offer and its plans in one gym. No existing row or grant changes, so the old API and Web keep working. Apply it before the API ([rules](api/offers.md)).

The additive migration `20261231013000` adds nullable `offer_id`, `offer_name` and `normal_price_minor` to `app.membership_periods`, with a check, a foreign key to `app.offers` and a partial index. `gymtrack_runtime` may insert only `offer_id`; the existing trigger fills the two others and refuses an offer that does not apply. `private.member_offers` gives the offers of one member, and `private.record_changed_price_payment` now refuses an amount with an offer. Existing rows keep null values, so the old API keeps working. Apply it before the API.

## Dashboard cash projection maintenance

The additive migration `20261219090000_dashboard_cash_projection.sql` adds the dashboard-only cash projection (`app.dashboard_cash_collectors`, `app.dashboard_cash_daily`, `app.dashboard_cash_site_state`). Payments and reversals maintain it atomically through write triggers keyed by collection site; the runtime role holds SELECT only. The migration marks pre-existing sites `ready=false` without running an unbounded ledger scan, so the dashboard keeps using the legacy summary until a site is rebuilt.

- Rebuild one site idempotently as the migration owner (the function takes a per-site advisory lock, replaces that site's projection from authoritative payment and reversal timestamps and marks it ready):

  ```sql
  SELECT private.rebuild_dashboard_cash_site('<organization_id>'::uuid, '<site_id>'::uuid);
  ```

- Migration `20261230123000_cancellation_day_totals.sql` adds `cancelled_later_count`, `cancelled_later_amount_minor` and `prior_reversed_amount_minor` to `app.dashboard_cash_daily` and fills them for ready sites from the saved cancellations. It stops if a ready site has no row for one of those days: rebuild that site, then apply again. The existing columns keep their values and meaning, so the previous API reads the same totals. Apply it before the API that reads the new columns. An unready site gets them from its next rebuild. Do not run a manual rebuild while this migration runs: one that already started can finish with the old function and leave the new columns at zero. If it happened, run the rebuild again.
- Repeat for every site that should use the projection. Retrying a rebuild is safe, and it coordinates with concurrent payment and reversal writers for that site.
- New sites start ready with an empty projection. Updating a site's timezone rebuilds that site's buckets under the same lock while preserving the prior readiness state: a site kept `ready=false` stays on the legacy path until an explicit rebuild activates it. A missing state row remains unready.
- Rollback/rollout switch: set `app.dashboard_cash_site_state.ready = false` for the affected sites. The projection statement then skips collector and daily scans through its readiness gate and both the dashboard and `GET /payments/summary` (`readDashboardCashSummary`) fall back to the legacy ledger summary for that request without altering the projected rows. A later explicit `private.rebuild_dashboard_cash_site` restores the fast path; a timezone edit alone does not re-enable a rolled-back site. No applied SQL is rewritten; use a reviewed forward correction for schema changes.
- Rebuild cost: both the manual rebuild and the timezone-update trigger hold the per-site advisory transaction lock until commit while they replace that site's daily and collector rows from all historical payments and reversals. Payment and reversal writers for that site wait on the lock for the whole rebuild, and long histories lengthen that wait. Run rebuilds per site outside long transactions, avoid rebuilding many sites in one transaction, and bound operations with appropriate statement/lock expectations.

## Automatic member archive

Migration `20261229160000_member_auto_archive_jobs.sql` extends the private
automatic archive storage from `20261229102208`: it creates the restricted
`gymtrack_archive` database role, lease cursors and digest tables, the archive
claim/apply/alert functions, the runtime requeue/keep/upcoming functions and the
organization reactivation trigger. Apply it in order after `20261229102208` and
before enabling `AUTO_ARCHIVE_ENABLED`. The API job connects only as
`gymtrack_archive` on the transaction pooler; the runtime role cannot execute
the archive claim/apply/alert functions, and the archive role cannot read
business tables.

Role login, activation, checks and rollback are in [automatic member archive operations](production/member-auto-archive.md).

## PROD releases (owner-controlled)

The owner authorizes each production release ([standing authorization](../AGENTS.md#standing-authorization)). An authorized merge of `develop` into `main` can then apply the waiting reviewed migrations, as one step of the [automated release](production/rollout.md#automated-release). Nobody runs PROD SQL by hand next to it. If it stops, SQL by hand needs a [separate owner authorization](production/emergency-recovery.md#what-each-authorization-covers). Gates, rehearsal and recovery are in [production/database-release.md](production/database-release.md).

- SQL must stay backward-compatible with the live app. Use Expand -> Deploy -> Contract for renames and drops.
- Risky SQL needs a [review entry](production/database-release.md#review-risky-sql) in the pull request that adds it.
- `pnpm db:plan:prod` and `pnpm db:apply:prod` belong to the [manual release](production/emergency-recovery.md#manual-release). Both need a tag on the live `main` SHA, so they cannot plan an automated release before it is published.

## Shared DEV coordination

- Git branches share one hosted DEV schema; API-only work needs no SQL application.
- Deliveries missing applied migrations in their manifests can fail verification; preserve the deployed API during pre-merge SQL application.
- Abandoning a branch does not remove its applied SQL. Keep exactly one applied-but-unmerged candidate and clear the blocker only after the exact SQL/checksums are merged and reconciled.
- A failed post-application check can follow successful SQL writes. Inspect history/catalog before retrying; use a reviewed forward correction, never a reset or replay.
- Verification compares the order of each table's live columns, not PostgreSQL's raw column number. A dropped column leaves a permanent gap in that number, and DEV has one in `app.announcements`. Missing, extra or reordered columns still fail.

## Local tooling

- Running the app needs only the workspace and DEV settings from Infisical or local env files; no local PostgreSQL, Supabase CLI or Docker.
- Migration scripts read `MIGRATION_DATABASE_URL` from the process environment and reject it when it equals runtime `DATABASE_URL`.
- The pinned CLI is invoked by `scripts/db/supabase.sh` (`pnpm dlx supabase@<.supabase-cli-version>`, currently 2.118.0); no global install or local stack is required.
- `pnpm test:database` is separate disposable PostgreSQL 17 acceptance (`scripts/db/test-isolated.sh` discovers PostgreSQL 17 on PATH or in standard install locations, with `GYMTRACK_TEST_PG_BIN` as an override); it never connects to hosted DEV/PROD. Full app/repository suites and `pnpm check` are CI gates, not default local handoff requirements.

## Historical boundary notes

Historical Oct 2026 cutover notes (`GYM-77`, `GYM-78/79`, `GYM-90/91`) are preserved in Git history.

## Non-negotiable rules

- Never rewrite, rename or reapply applied SQL; use forward corrections. Applied bytes and checksums are immutable history.
- Never bypass history with dashboard SQL or other clients; they do not take the advisory lock. Never use a submitted org/site ID as entitlement.
- Never put `MIGRATION_DATABASE_URL` in app/web runtime or reuse runtime credentials as migration credentials; never point the DEV command at PROD.
- Never weaken tests, grants or policies to obtain a pass; never reset shared DEV or replay a migration blindly.
- Stop and inspect live history/catalog on any uncertain or failed result — a failed post-apply check can follow a successful write. A deployment rollback does not undo SQL.
- Keep one applied-but-unmerged candidate. The advisory lock serializes execution, not compatibility decisions; abandoning a branch does not remove its SQL.
- PROD SQL runs only inside an authorized release. Follow the [production release authority](../AGENTS.md#standing-authorization) for every PROD step. Keep credentials and values out of logs and reports.

See [security](agents/architecture.md#database-and-authorization-boundary) and [delivery](delivery.md). Verify the live PostgreSQL version, creator and target at execution time; CI's PostgreSQL version does not establish the hosted version.

## Session-expiry migration and hook

[Session expiry](agents/architecture.md#session-expiry) needs three steps in
this order, on each environment. Code in `develop` does not show which steps an
environment has: read its ledger, served revision and hosted Auth setting.

| Step | DEV | PROD |
|---|---|---|
| 1. Both migrations, through `20261227133956` | `pnpm db:apply:dev`, before the merge | The `migrate` step of the [automated release](production/rollout.md#automated-release) |
| 2. API, then web | The merge into `develop` deploys both. Vercel does not order them, so check both | The `promote` step moves the API, then the web |
| 3. Auth hook | By hand, with the owner's authorization for DEV | By hand, after the release is live, with the owner's [separate authorization](production/rollout.md#steps-outside-the-job) for PROD |

1. **Migrations.** Do not pause between the two. The first policy requires an
   activity row, so joins can fail until the second migration restores access
   for valid pre-hook sessions. The first one aborts if `realtime.messages` or
   the `supabase_auth_admin` role is missing. The API that is already running
   keeps working, because `private.bootstrap_identity_read` stays. Before you
   enable the hook, verify that a fresh sign-in can join a private channel.
2. **API and web.** The API readiness check requires the new functions, so an
   API deployed too early answers `503` on `/health/database`. From this step,
   sessions older than one hour need a new sign-in.
3. **Hook.** Enable the Custom Access Token hook in the hosted Auth settings with
   `pg-functions://postgres/public/custom_access_token_hook`. SQL does not
   change hosted settings, and `supabase/config.toml` covers local Supabase
   only. Never enable it before step 1: Auth would refuse every token. Until it
   is on, the API still enforces both limits, but refresh keeps issuing tokens
   that the API refuses.

Then prove on the hosted project that sign-in and refresh reach the hook, that
an expired session cannot refresh, and that an open private Realtime channel
closes at the token deadline. Until then, report the hook as not proven.

**Rollback:** disable the hook first, then revert the web client and API
together. Verify that a new sign-in can join without an activity row and that a
revoked session cannot rejoin. The previous API cannot renew activity, so the
retained policies require a fresh sign-in after one hour. If the previous
Realtime behavior is required, review and apply a forward migration that
restores the previous policies before you revert the app. Never replay
migration history.


### Cash sessions (#842)

`20261231183903_cash_sessions.sql` creates session, movement-link and prepared-opening tables. The existing cash-movement trigger records the new link only on future movements. The organization transaction lock and the partial unique live-session index serialize movement assignment and counting; the persisted count and expected snapshot are returned only after counting. Runtime access is limited to authorized functions and owner-scoped export reads; no runtime write grant is added. History links are append-only. Roll forward with a reviewed correction; no old cash or payment rows are rewritten. No shared DEV migration was applied by the pilot.

`20261231184902_cash_session_adjustments_and_returns.sql` introduces append-only additions, cancellation and contest history and a separate owner-authorized physical return lifecycle. The same transaction lock serializes authorization, confirmation, revocation, movement assignment, and counts. Existing income and payment rows are unchanged. Owner exports include records of both histories. The previous endpoint no longer records a third-party drawer movement before recipient confirmation.

`20261231190403_cash_session_receipts_and_return_audit.sql` is a forward correction of the registered candidate, preserving the original migration checksum. It records actual drawer-return history only upon confirmation and provides the owner with the actor, timestamp and movement details; it adds no direct runtime grant.

`20261231190617_cash_session_lock_order_and_legacy_uuid.sql` acquires the shared organization lock before existing dashboard site locks on payment/reversal inserts, preserving the earlier lock order on commands and preventing the reproduced projection deadlock. It also generates valid RFC-style UUIDs for legacy authorizations, so a selected recipient can confirm them through the new API. No deployed migration was changed.

`20270101015000_staff_schedule_requests.sql` adds a default-off own-shift permission, nullable historical revision markers (new rows and subsequent edits receive revision IDs without rewriting past rows), and request/outcome history. Replacement and swap commands acquire the existing organization lock, re-check snapshots, scope and time, and cancel only the selected recurrence occurrence before inserting actual one-off slices. No cash table participates. Site-wide edit access remains the existing #838 permission, while own-only actions cannot edit colleagues. A swapped pair is committed atomically or not at all. No shared schema change or local executable verification is authorized for this pilot; generate cumulative catalogs through approved isolated CI.

`20270101012000_cash_handovers.sql` adds owner-scoped, append-only handover history and a grantable, default-off custom-role permission. A separate round does not make the immutable closed session eligible for payment assignment. It uses the existing organization lock, persisted initial expected amount, explicit count/note/confirmation events, a request identity and expected round. No payment or session amounts are rewritten. A trigger delivers at most one owner discrepancy notification for new counts. It is additive and does not alter the old API payload. No shared migration apply is authorized for this assignment; use isolated CI and regenerate the cumulative catalog.

`20270101013700_late_cash_closing.sql` adds site-local cash closing time, nullable exceptional counter and reason, and scoped read/command functions. Late state is derived from the original open time; historical cash amounts are unchanged. Reversal corrections read the immutable payment/reversal/movement link instead of rewriting a closed count. Deferred staff-access triggers revoke outstanding ineligible authorizations after final changes. Existing app payloads remain compatible; isolated CI and cumulative catalog regeneration must precede any application.

### Staff schedule (#838)

`20261231205100_staff_schedule.sql` adds `app.organization_schedule_settings`, `app.staff_schedule_shifts` and `app.staff_schedule_exceptions`, the `skipped_schedule` setup column, the `schedule.read` and `schedule.edit` permission keys, and the scoped schedule functions. It changes no existing row and the previous API keeps working. Apply it before the API: the dashboard workspace statement reads the new settings table and setup column. Runtime can read the tables under RLS and writes only through the functions.

A weekly series is a list of segments. A change of "this day and the next ones" keeps the end of a series that was already stopped, and a removed day refuses a later change. Reads use only the segments that touch the requested days, through `staff_schedule_current_idx`, so old shifts do not slow the week or the Dashboard.

### Member answers (#845)

`20261231232600_member_answers.sql` adds `app.member_answers`, its scoped functions, a partial index on unpaid `app.membership_periods` and a trigger on `app.member_archive_events`. It changes no existing row and the previous API keeps working. Apply it before the API: the members page, the unpaid list and the gym export read the new table.

A member has at most one pending departure. The archive trigger closes it in the same transaction as the archive, whichever screen or job archived the member. Access follows the member's current site, so an answer stays readable after a site move.

### Shift history and cash reminders (#840)

`20270101020500_schedule_history_cash_reminders.sql` adds the nullable `history_series_id`, an index on schedule audit events, and two read-only functions. It changes no existing row, and the previous API keeps working. Apply it before the API: the workspace and notification statements call `private.cash_shift_reminders`.

A reminder is computed, not stored. It follows the latest shift end that is due for an uncounted drawer, so a split day or a partial replacement reminds again at its last end.

### Monthly report (#847)

`20270101033000_monthly_report.sql` adds `private.report_sources`, a partial index on returned cash movements and three read-only functions. It changes no existing row, and the previous API keeps working. Apply it before the API. Runtime can only call `private.monthly_report`, which checks the live Owner again and returns totals.

`private.report_sources` is filled once, from the first saved event of each value. Before that moment the report shows no number. The definitions are in [Monthly report](api/monthly-report.md).

`20270101050000_monthly_report_list.sql` (#848) adds one read-only function, `private.monthly_report_list`. It pages the same event rows with the member of each line, for the Owner only. It changes no existing row. Apply it before the API.
