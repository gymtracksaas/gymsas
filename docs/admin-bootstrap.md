# Platform Admin operator bootstrap (GYM-14)

The supported operator command creates or restores a Platform Admin grant for
one existing, confirmed Supabase Auth account. It does not create an account,
change a password, send mail or grant customer organization access. No HTTP
bootstrap route exists. Existing API guards read the resulting active
`private.platform_admins` row through the restricted runtime connection.

## Current phase and authority

This is the code/runbook phase. Do not execute against shared DEV or PROD as
part of implementation or CI. Independent final-source review, exact-head
CircleCI application/database validation, normal develop merge and protected
postmerge validation precede a separately authorized owner-operated DEV run.
PROD remains blocked by its unverified entry in [the target registry](environments.json).
Do not change that registry to bypass this gate.

## Owner execution, after separate authorization

Use the pinned Node/pnpm toolchain and installed API dependencies. Obtain
credentials through the approved private configuration process; do not place
them in CLI arguments, shell history, source, terminal output or a public log.
Supply these environment variables through a private environment-file loader
or the operator's secret manager, never shell tracing or `source`:

| Variable | Requirement |
| --- | --- |
| `GYMTRACK_TARGET_ENV` | Explicit `dev`, matching `--env` |
| `MIGRATION_DATABASE_URL` | Verified target's operator `postgres.<project-ref>` session-pooler credential, distinct from runtime |
| `SUPABASE_URL` | Exact verified target registry API URL |
| `SUPABASE_SECRET_KEY` | Same project's server-only Auth administration credential |
| `GYMTRACK_BOOTSTRAP_OPERATOR_REF` | UUID referencing an access-controlled change record identifying the human operator, authorization and purpose; never an email or secret |

Keep `DATABASE_URL` out of the operator process unless needed for the existing
verifier's runtime-credential reuse check. Never put the operator credential in
an application environment. CI execution is rejected.

With those variables supplied privately, the command contract is:

```sh
pnpm --silent admin:bootstrap --email <verified-auth-email> --env dev
```

Alternatively, load a protected operator file directly with Node (the path must
be private and the file must not be committed):

```sh
node --env-file=/absolute/private/operator.env scripts/admin/bootstrap.mjs --email <verified-auth-email> --env dev
```

Use `--silent`: pnpm's normal script banner echoes arguments, including email.
The email is an argument and may be visible in process listings/history. Run in
an operator-controlled session with appropriate history controls; do not copy
the invocation into evidence or enable command echoing. The command's own
output contains no email, principal ID, credential or raw provider/SQL error.

Before the run, verify the intended account and coordinate against concurrent
Auth account/email changes. Auth enumeration is read-only and paginated; a
second ID lookup refreshes eligibility before the database transaction.
Missing, duplicate, malformed, anonymous, unconfirmed, deleted or currently
banned accounts fail closed. A failed/incomplete enumeration also fails closed
(maximum 100 pages of 1,000 users, ten-second timeout per request). These Auth
reads cannot form an atomic snapshot with a later database commit. Owner
acceptance must recheck the intended account and normal authorization after
the operation; concurrent provider changes remain outside the SQL transaction.

Target verification runs before any Auth request or database connection. The
database session must be the operator `postgres` user. A transaction-level
advisory lock serializes bootstrap invocations, including the first insertion.
The primary key prevents duplicate grants. An active grant preserves its
original fields; a revoked grant is restored with a new grant timestamp and
cleared revocation/grantor fields. The operator is not falsely recorded as the
beneficiary Auth account.

Grant changes and one `platform_admin.bootstrap` audit event commit together;
an unchanged active grant still records an audited invocation. Audit stores the
beneficiary as `resource_id`, a null Auth actor, and metadata containing the
operator reference, actual database session user, environment/project,
created/restored/unchanged outcome and unique operation UUID. Human attribution
depends on retaining the referenced protected operator record. Audit evidence
is access-controlled personal data and must not be pasted into public logs.

Exit zero confirms the transaction committed. A nonzero exit prints only a
generic failure: no success is confirmed. A connection loss can make commit
outcome uncertain; inspect protected audit evidence before retrying. Retrying
an eligible active grant is safe and produces another invocation audit. No
rollback command or grant revocation workflow is introduced by this slice.

## Evidence and remaining gates

Local tests inject Auth responses and database doubles. The isolated database
suite exercises real independent connections, measured lock overlap, atomic
audit rollback, runtime rejection, restoration and normal runtime eligibility.
Run PostgreSQL acceptance only in isolated CircleCI for this task, never local
PostgreSQL/Docker or shared DEV/PROD.

After separate owner authorization, record the executed DEV command revision,
protected audit/change-record reference, intended-account confirmation and
normal Auth/API authorization evidence without copying PII or secrets. Keep
GYM-14 open until its operational acceptance criteria are evidenced. Source
checks, database CI, review, merge and postmerge validation do not establish
that an actual DEV grant or hosted normal Auth journey succeeded.
