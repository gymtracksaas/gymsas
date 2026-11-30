# Payment-period API scope

[GYM-56](https://linear.app/egawilldoit/issue/GYM-56/payments-v1-add-membership-periods-cash-receipts-settlements-and)
is complete for its narrowed, merged scope: agreement-currency snapshots, canonical
calendar calculations and period generation/read APIs. The Owner checkout in
[#34](https://gitlab.com/trackgym101/gymsas/-/work_items/34) adds full cash collection
at the period's site and reasoned reversal using the owner's personal code.

## Current operations

The implemented operations and response shapes are specified in
[the OpenAPI contract](payment-periods-api.yaml).

All routes require the verified Supabase bearer and `X-Organization-Id`. Live
Owners, Managers and custom staff with the activated grants below may read their
allowed organization/sites. Suspended
organizations retain permitted reads; writes are denied. Responses are private,
no-store. Reuse the existing 400/401/403/404/409/503 error contract.

| Method and route | Behavior |
| --- | --- |
| `POST /membership-periods` | Create one complete calendar period inside an existing agreement. Requires `Idempotency-Key`. |
| `GET /membership-periods` | List authorized periods and their derived settlement state. |
| `GET /membership-periods/:id` | Read a period, price snapshot, site date and effective settlement. |
| `GET /payments` | List existing immutable cash receipts in the permitted coverage scope. |
| `GET /payments/:id` | Read a receipt, its reversal if any and the period's current state. |
| `GET /payments/summary` | Read the Owner net cash summary (Today / This Week / This Month) with site and assistant breakdowns. |
| `POST /payments/cash-code` | Create or replace the active Owner's code after fresh password verification. |
| `POST /payments` | Confirm the displayed period and exact amount with the cash code and a retry key. |
| `POST /payments/:id/reversals` | Correct the current settlement with a reason, cash code and retry key. |

Creation body: `{ "membershipId": "<uuid>", "periodIndex": 0 }`. Index is a
JSON integer from 0 through 10000. Add `exemptReason` (1–500 trimmed characters)
only for a zero-price agreement; no fake payment is created. No ownership, dates,
price, currency or status can be supplied. Unknown properties are rejected.

The retry key must contain 16–200 ASCII letters, digits, underscores or hyphens.
Retain it after an uncertain network result and retry the same body. Same actor,
organization, operation and key resolve to the same resource; a different body
with that key conflicts. Live authorization is checked on every retry. Creating
the period, retry record and audit event succeeds or rolls back together.
The organization transaction mutex serializes competing app writes, and the
database exclusion constraint rejects overlapping non-cancelled coverage even
when different retry keys are used.

List filters: `siteId`, `memberId`, `membershipId`, `periodId`, `state`,
`dateFrom`, `dateTo`, `limit` (default 25, maximum 100), `offset` (maximum 100000).
The receipt list additionally accepts `recordedByAuthUserId`,
`receivedFrom` and `receivedTo`: the collection date of `received_at` in the
collected site's timezone, distinct from the coverage filters. Repeated/unknown
parameters and invalid date ranges are rejected. Date filters select coverage
intersecting the inclusive requested range; for receipts they filter the
associated coverage, not the cash-received timestamp. State filters apply before
pagination. The envelope is `{ items, limit, offset, hasMore }`. Each receipt
carries `recordedBy: { id, email }`, with the collector's staff email when the
caller can read that staff directory row and `null` otherwise.

Period state is `cancelled`, `exempt`, `paid`, `overdue` or `unpaid`. Paid means
there is a current settlement. Overdue means an expected, unsettled period's due
date is before today's date in the coverage site's timezone. A due date equal to
today remains unpaid. Membership validity is a separately calculated value.
Money is returned as a base-10 integer string in MAD minor units, including values
larger than JavaScript's safe integer range; dates are YYYY-MM-DD and timestamps
are UTC ISO strings. No payment status is stored on a receipt.

## Authorization and custom roles

[GYM-93](https://linear.app/egawilldoit/issue/GYM-93/sprint-2-enforce-custom-role-permissions-on-existing-financial-apis)
binds the five operations above to the canonical action catalogue. The rules are
enforced against the live staff membership, the live site assignments and the
live organization state on every request, so a revoked membership, a removed
grant or a removed site takes effect immediately even with a still-valid token.
The organization header selects the organization; it is never entitlement.

| Operation | Action | Additional required grants |
| --- | --- | --- |
| `GET /membership-periods`, `GET /membership-periods/:id` | `periods.read` | none |
| `GET /payments`, `GET /payments/:id` | `payments.read` | `periods.read` |
| `GET /payments/summary` | `payments.summary.read` | none |
| `POST /membership-periods` | `periods.generate` | `periods.read`, `memberships.read`, `members.read` |

The summary is its own catalogue resource: a legacy Manager receives 403, never
zeroed totals, and a custom role is served only the payments collected at its
assigned sites. The buckets run in each payment's collected site timezone —
Today is the site-local calendar day, This Week ISO Monday 00:00 site-local,
This Month the 1st 00:00 site-local, each to now — grouped on `received_at`.
Reversed payments are excluded from every net total; `reversedCount` and
`reversedAmountMinor` report the reversals whose `reversed_at` falls in the
bucket, so a receipt received before site-local midnight and reversed the next
day is accounted for without distorting net cash. Money is a base-10 integer
string in MAD minor units.

The co-grants are read grants, not writes: they authorize the rows the operation
already reads. `GET /payments` needs `periods.read` because a receipt is read
through the membership period it settles and the state it reports is derived
from that period's settlement. `POST /membership-periods` needs `periods.read`
for the created period in its response, `memberships.read` for the agreement it
validates and `members.read` for the active member it checks; the database
trigger that validates the new coverage reads the agreement under the same
restriction.

A custom role is denied unless the deployment has activated the exact action
in the custom-role rollout, which is disabled by default, and the role stores
that exact grant. Legacy Owner and Manager behaviour is unchanged. A missing
grant is a 403: it never becomes an empty list, an unpaid period, an absent
reversal, a 404 or a false business conflict. A denied or disabled generation
creates no period, no idempotency receipt and no audit event.

The period and receipt reads are site-scoped: a custom role sees the rows of
the sites it is assigned to, and a role without any assigned site sees none.
The full relation-by-relation dependency matrix, the RLS branch each action
relies on and the measured database evidence are recorded in
[the GYM-93 architecture note](architecture/gym-93-financial-permissions.md).

## Calendar and legacy agreement behavior

Calculate every boundary from the agreement's original start and snapshot
interval. For a monthly anchor of 31 January 2028, period 0 is
`[2028-01-31, 2028-02-29)` and period 1 is `[2028-02-29, 2028-03-31)`.
Three- and twelve-month agreements use the same rule. Due date equals startsOn;
grace is zero days. Membership end dates remain inclusive; the period's last day
is its exclusive end minus one calendar day.

Generation reads the agreement's captured price, interval, rule and currency,
never the mutable current plan's terms. Non-MAD agreements cannot generate MAD
payment periods. A clipped legacy agreement that cannot contain a complete
period produces 409. Generation does not prorate prices, expand dates or modify
the agreement. Correct its dates through the existing authorized workflow before
creating coverage. Once a period exists, plan/date changes to that agreement are
rejected; recorded status changes remain available. Renewal creates its own new
agreement under GYM-68.

A custom role can read assigned-site coverage through the GYM-93 financial
operations when `periods.read` is stored and activated. Membership grants alone
do not authorize that read.

The Membership write path still uniformly refuses custom-role plan or date
corrections with 403 FORBIDDEN, whether coverage exists or not, even if the role
also has financial grants. `canObserveMembershipCoverage` in
`apps/api/src/memberships/memberships-write.service.ts` still excludes custom
roles; GYM-93 did not change that guard. With activated `memberships.update` and
`memberships.read`, a custom role may change the recorded status. Lifting the
correction restriction requires a separate reviewed change; merging the
financial read policies did not lift it. The database trigger remains the last
line of defence for protected agreement changes. See
[GYM-92 Membership permissions](architecture/gym-92-membership-permissions.md).

## Test the implemented slice

Run [focused local checks](agents/testing-debugging.md#focused-checks) for changed
period/payment behavior, HTTP success/denial cases and relevant lint/types. The
complete API pipeline remains required in CI, not as a default local prerequisite.
With optional disposable PostgreSQL 17 binaries, set
`GYMTRACK_TEST_PG_BIN` and run from the root:

```sh
pnpm --filter api exec vitest run --config vitest.config.database.ts test/payments.integration.test.ts test/payment-catalog.integration.test.ts
```

These tests create isolated loopback databases, exercise the HTTP routes with
synthetic verified identities and run business queries as `gymtrack_runtime`.
They cover snapshot preservation after plan edits, February, replay/conflict,
overlap, partial legacy coverage, currency, Owner/Manager/site/tenant denials,
suspension and both migration catalogues. They do not prove hosted DEV behavior
or cash-receipt atomicity. The checkout browser journey exercises the cash commands against isolated PostgreSQL.

Manual API testing against shared DEV requires the applicable schema and a
compatible local API, following the [migration runbook](database-migrations.md).
Local acceptance does not establish deployed or hosted acceptance. Use an owned synthetic
agreement, POST a period, GET it again, repeat the same keyed command, then try a
different key for the same interval and verify 409. Confirm the original
agreement dates and recorded status have not changed. Follow the migration
runbook; no fixture reset or migration-test command may target hosted DEV.

## Remaining work

Cross-site collection, backdated receipts and interruption/site-move semantics
remain separate product decisions for GYM-63/GYM-64. Checkout records cash at
the current instant and the period's own site. Shared DEV and hosted acceptance
follow the migration and delivery runbooks.
