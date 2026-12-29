# Automatic member archive operations

This runbook explains how to activate, check, monitor, recover and disable the
automatic archive of inactive gym members. It is an operator procedure, not
evidence that hosted scheduled execution works. The code and tests exist, but
no production cron has run this job and the hosted schedule has not been
verified.

## What the job does

The API job is `GET /internal/jobs/member-auto-archive`. It requires
`Authorization: Bearer <CRON_SECRET>` and no user session. It connects to the
database as `gymtrack_archive` through the dedicated transaction-pooler URL in
`ARCHIVE_DATABASE_URL`, one short transaction per batch of at most 25 members,
with a 200 ms pause between batches and a 60-second worker budget.

The job first takes a non-blocking advisory lock and the single 90-second lease
`private.member_auto_archive_lease`. It then mixes two sources of work:

- due rows in `private.member_auto_archive_work` whose `next_action_at` has
  arrived, and
- new members found by a persistent `member_number` cursor that stops at the
  first member created less than one hour ago.

For each member it takes the gym advisory lock and customer row lock when
available; a locked gym or customer is deferred for 10 minutes. Decisions are
taken live in `archive-decision.ts` under those locks. The two business
statements per batch are `private.claim_member_auto_archive_batch` and
`private.apply_member_auto_archive_batch`.

The job sends a notice when a member reaches `anchor + 6 months - 8 days`. The
anchor is the latest of registration, non-cancelled coverage end, return,
Garder, or payment after the current notice. It archives only when today is at
least both `anchor + 6 months` and notice date + 8 days, and at least 168 hours
have passed since the notice was delivered. Renewal, payment, return, Garder,
membership cancellation or suspension clears or supersedes the notice;
reactivation clears it.
An automatic archive never changes a membership, membership period or payment.
It sets `archived_at`, writes one `app.member_archive_events` row with origin
`automatic`, writes one `member.auto_archived` audit event, deletes the work row
and queues owner notifications. A run ends with one of `drained`, `pending` or
`busy`; a batch failure answers HTTP 500.

See [the member archive API contract](../api/members.md#automatic-archive-804)
for the owner pages, Garder, notifications and history behavior.

## Current state

Automatic archive is **off** and nothing is scheduled:

- `AUTO_ARCHIVE_ENABLED` is not enabled; while it is not exactly `true`, the
  owner archive routes and the job route answer `404`, and `GET /members` adds
  no `autoArchive` marker. Background requeue hooks do nothing.
- **Nothing is scheduled today.** There is no cron entry in the API
  deployment configuration. The intended target is one daily Vercel Cron on
  the API project only, path `/internal/jobs/member-auto-archive`, schedule
  `0 2 * * *` UTC, production only; it is added only by the activation
  procedure below.
- The database migration may already be applied, but `gymtrack_archive` is
  created `NOLOGIN` and no worker credentials are provisioned.

Read the target project and database from the live environment registry and
Vercel dashboard before changing anything. Never point the job at DEV or use
the API runtime role for it.

## Prerequisites

### 1. Owner decision and plan check

Activation is an explicit owner decision. Before starting, the owner must also
confirm the Vercel plan. Vercel Hobby restricts commercial use, and its cron
limits differ from paid plans. This runbook assumes the documented daily
schedule; do not enable it on an account whose plan or usage does not allow it.

Production crons run only on production deployments, not previews or the
shared `develop` deployment. Vercel Cron does not follow redirects, so the
production API must answer the path directly without redirecting.

### 2. Database migration and role state

The two migrations must be applied and verified in order through the normal
authorized release or migration procedure:

- `20261229102208_member_auto_archive_storage.sql`
- `20261229160000_member_auto_archive_jobs.sql`

Verify the worker functions exist and read the role state in a read-only
query:

```sql
SELECT
  to_regprocedure('private.claim_member_auto_archive_batch(integer)') IS NOT NULL AS claim_ready,
  to_regprocedure('private.apply_member_auto_archive_batch(jsonb)') IS NOT NULL AS apply_ready,
  (SELECT rolcanlogin FROM pg_catalog.pg_roles WHERE rolname = 'gymtrack_archive') AS archive_can_login,
  coalesce((SELECT rolsuper OR rolbypassrls FROM pg_catalog.pg_roles WHERE rolname = 'gymtrack_archive'), true) AS archive_is_privileged;
```

`claim_ready` and `apply_ready` must be `true`, and `archive_is_privileged`
must be `false`. The role is `NOLOGIN` until the next step. It is
`NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE NOREPLICATION NOINHERIT` and
must stay that way.

### 3. Give the archive role a login

The migration creates `gymtrack_archive` as `NOLOGIN`. A database operator with
the required authority must give it a strong password and `LOGIN` in the
target database. Use the approved secret channel; never put the password in the
repository, a ticket, a shell history or a public document.

```sql
ALTER ROLE gymtrack_archive LOGIN PASSWORD '<generated-strong-password>';
```

The API connects with the pooled username
`gymtrack_archive.<project-ref>`. URL-encode any reserved character in the
password before placing the connection string in the secret store.

### 4. Production API environment variables

Set these on the **production** environment of the API Vercel project through
the reviewed secret/config workflow. Environment changes take effect only on a
new deployment.

| Variable | Required value |
| --- | --- |
| `AUTO_ARCHIVE_ENABLED` | Leave unset or exactly `false` for the first deployment. Enable later with the exact lowercase value `true`; any other value, including `TRUE`, keeps the worker and owner routes off |
| `CRON_SECRET` | A server-only secret of at least 16 characters with no whitespace. Vercel sends it to the cron request as `Authorization: Bearer <CRON_SECRET>`; keep the same value on the production API deployment |
| `ARCHIVE_DATABASE_URL` | The dedicated transaction-pooler URL for `gymtrack_archive.<project-ref>`: host must end in `.pooler.supabase.com`, port must be `6543`, database path must be `/postgres`, username must match `gymtrack_archive.<project-ref>` with lowercase letters/digits, and a password is required. The API removes query parameters and verifies the Supabase root certificate itself. The session pooler on port `5432` is rejected |

Do not reuse `DATABASE_URL` or the runtime role for this job.

### 5. Cron configuration lives in the generated Build Output API config

The API project does not use `apps/api/vercel.json` for this schedule. Its
build runs `pnpm --filter api run build:vercel`, which calls
`apps/api/bundle.mjs` and writes the Vercel Build Output API directory. Vercel
reads cron schedules from the generated `.vercel/output/config.json`.

When the activation step below adds the schedule, the generator must write
this entry into that object:

```json
{
  "version": 3,
  "routes": [{ "handle": "filesystem" }, { "src": "/(.*)", "dest": "/index" }],
  "crons": [
    { "path": "/internal/jobs/member-auto-archive", "schedule": "0 2 * * *" }
  ]
}
```

Use the existing `version` and `routes` values plus the `crons` array; do not
copy a shortened config. The schedule is one daily cron on the **API project
only**, path `/internal/jobs/member-auto-archive`, expression `0 2 * * *`
(02:00 UTC), production only. Do not add it to the web project or to
`apps/api/vercel.json`.

On Vercel Hobby the plan allows once-daily cron execution; the job may run at
any minute during that UTC hour, does not retry a missed invocation, and may
miss or duplicate a run. The API is idempotent for duplicate invocation, but a
cron that never starts cannot report itself; see [monitoring](#monitoring).

After the first production deployment that carries this generated config, open
the API project in Vercel, go to **Cron Jobs**, and confirm that the single
daily job appears with this path and schedule on production only. A deployment
without that confirmation is not proof that the schedule exists.

## Activate

Perform these steps in this order. Stop if any check fails.

1. **Apply and verify the migrations** from [prerequisites](#2-database-migration-and-role-state).
   Do not continue while either function is missing or the role is privileged.
2. **Set the role login and password** in the target production database from
   [step 3](#3-give-the-archive-role-a-login). Confirm the role is still not a
   superuser and cannot bypass RLS.
3. **Set the production API environment** from [step 4](#4-production-api-environment-variables):
   `CRON_SECRET`, `ARCHIVE_DATABASE_URL`, and `AUTO_ARCHIVE_ENABLED` absent or
   exactly `false`. Do not add the cron yet.
4. **Deploy the production API with the flag off.** Verify the deployment is
   the production deployment, `/health/database` is healthy, the owner archive
   routes answer `404` for a signed-in owner with `X-Organization-Id`, and
   `GET /internal/jobs/member-auto-archive` answers `404`. Confirm no
   `member_auto_archive_run` line appears. The worker cannot connect or archive
   in this state.
5. **Turn the flag on and redeploy.** Set `AUTO_ARCHIVE_ENABLED=true` on the
   production API deployment only, deploy, and verify the new deployment is
   healthy. Owner routes are now available and `GET /members` can add the
   owner `autoArchive` marker; the job route exists but there is still no
   schedule, so nothing runs automatically.
6. **Add the schedule and deploy.** Add the `crons` array from [step 5](#5-cron-configuration-lives-in-the-generated-build-output-api-config)
   to the `config.json` written by `apps/api/bundle.mjs`, deploy the production
   API, and confirm the job under **Cron Jobs** in the Vercel dashboard. Record
   the deployment SHA and UTC time. Confirm the schedule is on production only
   and the path is not behind a redirect.

Hosted scheduled execution has **not** been verified. After the first expected
02:00 UTC hour, use [checks after first runs](#checks-after-first-runs) to
confirm the cron actually invoked the job and authenticated. If no run appears,
treat it as a missed run and diagnose before relying on the feature.

## Checks after first runs

### Vercel and API logs

Open the API project in Vercel, check **Cron Jobs** and the production
deployment logs. Each authorized invocation that reaches the worker writes one
JSON console line:

```json
{"event":"member_auto_archive_run","outcome":"drained","batches":1,"noticed":25,"archived":0,"deferred":0,"durationMs":1234.5,"gapHours":null}
```

Check:

- `outcome`: `drained` means the run found no more work under its batch limit;
  `pending` means the 60-second worker budget ended with work left; `busy`
  means another run held the job advisory lock or the lease. A failed started
  run logs `failed` and normally answers HTTP 500.
- `batches`, `noticed`, `archived`, `deferred`, and `durationMs`: confirm the
  run is making progress and batches are short. `noticed` can be high on the
  first runs because every existing inactive member needs a fresh notice.
- `gapHours`: hours since the previous committed batch, or `null` when there
  was no previous batch or the run was `busy`. A gap over 30 hours triggers the
  job's `missed` platform alert on the next successful run.
- Expect the first activation to create notices, not archives. Members cannot
  be archived until at least 168 hours after their notice and the calendar
  archive date has arrived. A member already past the old archive date still
  gets a new notice first. Archives should therefore begin after the notice
  period, not on the first batch.

Opening the route when the flag is off answers `404`; a missing or wrong bearer
answers `401`; an invalid runtime configuration or batch failure answers `500`.
Configuration and authentication rejections happen before the worker starts
and can produce no `member_auto_archive_run` line. Use Vercel request logs and
the external missed-run alert for those.

### Notifications

The job writes platform notifications to `private.platform_notifications` for
active platform admins (visible through the admin notification endpoints):

- `member_auto_archive.failed:<Casablanca-date>` when a started run fails;
- `member_auto_archive.backlog:<Casablanca-date>` when a run ends `pending`;
- `member_auto_archive.missed:<Casablanca-date>` when the previous batch is
  more than 30 hours old. Each kind is written at most once per admin per day.

Gym owners receive their richer in-app notice and archive summary through
`app.staff_notifications`, keyed `member_auto_archive.notice:<date>` and
`member_auto_archive.summary:<date>`. Confirm the notification bell and the
automatic archive page show the expected counts; never use notification text
as the only record.

### Read-only database checks

Use a read-only connection and short query. These checks never print member
names or payment details.

```sql
SELECT last_batch_at, expires_at, scan_after, epoch_started_at
FROM private.member_auto_archive_lease
WHERE singleton;

SELECT
  count(*) FILTER (WHERE next_action_at <= now()) AS due_now,
  count(*) FILTER (WHERE notice_revision IS NOT NULL) AS noticed_tracked,
  count(*) AS tracked_total
FROM private.member_auto_archive_work;

SELECT count(*) AS automatic_archives
FROM app.member_archive_events
WHERE origin = 'automatic' AND action = 'archived';
```

Confirm `last_batch_at` advances after each scheduled run, `due_now` falls
after a `drained` run (it should be zero or consist only of work deferred by a
locked gym or customer), and `automatic_archives` only grows after the notice
period. An administrator can compare `app.membership_periods` and
`app.payments` counts and totals before and after a run; the archive job must
never change them. The automatic archive performance harness checks this
invariant on disposable PostgreSQL and prints its report when run with:

```sh
pnpm perf:database member-auto-archive.perf.ts
```

That harness uses disposable local PostgreSQL only and never connects to DEV or
PROD. See [testing](../agents/testing.md#database-performance-baseline) for
its dataset variable and the rest of the performance commands.

## Monitoring

There are three layers. Configure all three before leaving the schedule on.

1. **Vercel Cron Jobs and API logs.** Confirm each daily job appears as
   invoked on production and inspect the `member_auto_archive_run` line. On
   Hobby, a missing invocation or a duplicate invocation within the hour is
   expected behavior. A duplicate normally logs `busy` with `batches: 0` and
   changes no data.
2. **Platform notifications.** Active platform admins receive best-effort
   `failed`, `backlog` and `missed` rows from the job. These are stored in the
   database, so they survive log retention. Delivery depends on the job
   starting and reaching its alert code; a job that never starts reports
   nothing.
3. **External missed-run alert.** Configure an external alert rule outside
   this job, for example over the API's production logs or Grafana Loki, that
   fires when there is no `member_auto_archive_run` line in a rolling 26-hour
   window, or when the scheduled Vercel cron reports no successful invocation.
   Send it to the owner on-call channel. A 26-hour window leaves time for the
   Hobby hour and the job's own 30-hour threshold while still catching a
   missed daily run before a multi-day outage. The rule must not depend on the
   job logging, because a job that never starts cannot report itself. Test the
   rule once by checking its current state; do not disable the real job to
   test it.

Also watch the existing API Grafana/Sentry signals for unexpected 500s,
database timeouts or lock waits during the 02:00 UTC hour. See [runtime
monitoring](../observability/runtime-monitoring.md) for the existing API
telemetry.

## Failure and recovery

| Situation | What you see | What to do | Safety result |
| --- | --- | --- | --- |
| Interrupted run (deploy, killed process, lost network) | Process exits during a batch; a started run may log `failed` or stop without its final line; the next invocation may be `busy` | Wait for the 90-second lease and transaction lock to expire, then let the next scheduled run continue. The interrupted batch transaction rolls back as a whole | No partial member write from the interrupted batch; committed batches stay committed. Wait 90 seconds before a manual retry if the next run reports `busy` |
| Duplicate invocation | Two overlapping invocations; one logs `busy` with `batches: 0` and HTTP 200, or both start close together on a retried edge | No action for occasional duplicates; check whether a `pending` run overlapped the schedule. Do not add a second cron | The job advisory lock `804,1` and the single lease let only one worker process; no member is archived twice |
| Failed batch | HTTP 500; a started run logs `failed` and may write a `failed` platform alert; status in Vercel shows an error | Read API and Vercel logs, find the database error or deploy cause, fix it, then let the next scheduled run retry. A deadlock or lock error is retried once inside the same batch; other errors stop that run | The failed batch rolls back; earlier batches remain; no partial archive. A configuration failure may produce no run line or alert, so check the request log too |
| Expired lease | An invocation cannot claim the lease and answers `busy`; the lease row's `expires_at` is earlier than now | Check the database clock and `private.member_auto_archive_lease`. The next run after expiry takes over automatically. If no run is active, confirm no long-running worker holds the job lock | The lease expires after 90 seconds and is keyed to the database clock; an expired holder cannot block recovery forever and cannot archive a second time |
| Database timeout | HTTP 500 or a failed run with `57014` (statement timeout), lock timeout, or `pending` under load; client timeout/connection error; `failed` alert | Check Supabase database and pooler health, active locks, slow queries and load. The batch limits are 3 s statement timeout, 250 ms lock timeout, 8 s transaction timeout, 4 s client query timeout and 3 s connect timeout. Resolve contention or database health, then retry on the next run | The timed-out batch rolls back. The job never uses a session-mode connection; keep `ARCHIVE_DATABASE_URL` on port `6543` |
| Missing credentials | Route returns `500` or connection failure; `AUTO_ARCHIVE_ENABLED` not `true` returns `404`; `CRON_SECRET` missing/short/whitespace or invalid `ARCHIVE_DATABASE_URL` fails before the run line; wrong database role password fails in the worker and may log `failed` | Correct the production API environment variables or database role login through the reviewed secret workflow, then redeploy. Verify `ARCHIVE_DATABASE_URL` host, port `6543`, username `gymtrack_archive.<project-ref>`, `/postgres` path and password encoding | No archive data changes while the job cannot authenticate; never fall back to `DATABASE_URL` or DEV credentials |
| Unauthorized call | `401` from the job route; no `member_auto_archive_run` line and no database connection; unexpected 401 burst in Vercel logs | Verify the production API has the intended `CRON_SECRET`, then confirm Vercel Cron sends the matching `Authorization: Bearer <CRON_SECRET>`. If rotating, update the secret and redeploy together. Treat public probing as noise unless it succeeds | The route refuses missing or mismatched secrets before opening the archive connection; a valid secret is still server-only |
| Growing backlog | `outcome: pending`, high `batches`, a `backlog` platform alert, `due_now` rising, and repeated `pending` days | Check whether one daily run is enough: each run has a 60-second budget, batches of 25 and a 200 ms pause. First activation also discovers every member with the cursor. Review database timeouts, deferrals and locked gyms. The owner may authorize an extra manual invocation or a plan/schedule change if capacity is insufficient | Work remains durably in `private.member_auto_archive_work`; nothing is lost by a `pending` run. Members are not archived early to catch up |
| Missed runs | No `member_auto_archive_run` line and no Vercel cron invocation for the expected day; the external alert fires; the job's own `missed` alert appears only on its next successful run | Check Vercel **Cron Jobs**, production deployment assignment, plan limits and API logs for `404`/`401`/`500`. Confirm the generated `config.json` still has the `crons` entry. After fixing, let the next run catch up; the owner may authorize one immediate invocation. Verify the external alert clears | Missed work stays in the queue. A missed run alone never archives members; if the gap is longer than five days, expect the epoch reset below |
| Outage over 5 days | The next run logs a long `gapHours` and `missed` alert; `private.member_auto_archive_lease.epoch_started_at` resets and `scan_after` returns to `0`; old notices no longer qualify | Let the run rescan and send fresh notices. Expect a notice wave, no mass archive from expired notices, and archiving only after the new notice period. Do not manually backdate work rows or relax the 168-hour rule | A lease whose `last_batch_at` is more than five days old (or absent) starts a new epoch and resets the cursor; notices delivered before the new epoch are invalid, so the job behaves conservatively instead of bulk-archiving from stale notices |

## Rollback

Roll back in this order. Do not start by turning the flag off while the cron
still points at the route, and do not weaken the database role grants.

1. **Disable the cron.** Remove the `crons` entry from the `config.json` written
   by `apps/api/bundle.mjs` and deploy the production API, or disable the
   scheduled job in the Vercel dashboard if that control is available. Confirm
   in **Cron Jobs** that production no longer lists
   `/internal/jobs/member-auto-archive`. Vercel Cron does not follow redirects,
   so do not rely on redirecting the route.
2. **Turn the flag off and redeploy.** Set `AUTO_ARCHIVE_ENABLED=false` (or
   remove it) on the production API and deploy. Confirm the owner archive
   routes answer `404` for a signed-in owner, the job route answers `404`,
   `GET /members` no longer returns the `autoArchive` marker, and requeue hooks
   stop writing archive rows. Existing notices, work rows, archives and
   notifications remain; turning the flag on again later resumes from the
   stored state.
3. **Revoke the archive role login.** In the target database run:

   ```sql
   ALTER ROLE gymtrack_archive NOLOGIN;
   ```

   Clear or rotate the password through the approved secret workflow if it was
   exposed or is no longer needed. Existing migrations, grants, archive rows
   and history are not undone.

**Vercel Instant Rollback warning.** Promoting an older deployment also
restores that deployment's configuration and environment variables. Check the
older deployment has no `crons` entry and has `AUTO_ARCHIVE_ENABLED` off before
using instant rollback to disable this feature; otherwise it can restore the
schedule or the flag. Vercel rollback never undoes SQL, role changes, archives
or notifications.

Keep the schedule off while diagnosing a rollback. Re-enable only through the
full [activation order](#activate), after confirming the owner decision again.

## Related documentation

- [Member API and archive behavior](../api/members.md#automatic-archive-804)
- [Database migrations and archive schema](../database-migrations.md#automatic-member-archive)
- [Runtime monitoring and notification endpoints](../observability/runtime-monitoring.md)
- [API notification endpoints](../api/notifications.md)
- [Database performance baseline and this job's harness](../agents/testing.md#database-performance-baseline)
