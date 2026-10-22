# Payment-period API preparation

[GYM-56](https://linear.app/egawilldoit/issue/GYM-56/payments-v1-add-membership-periods-cash-receipts-settlements-and)
is in progress. This candidate delivers agreement-currency snapshots, canonical
calendar calculations and period generation/read APIs. Cash recording and
reversal commands still need implementation after the remaining product answers;
the complete payment workflow is not delivered by this candidate.

## Current operations

The implemented operations and response shapes are specified in
[the OpenAPI contract](payment-periods-api.yaml).

All routes require the verified Supabase bearer and `X-Organization-Id`. Only
live Owners or Managers may read their allowed organization/sites. Suspended
organizations retain permitted reads; writes are denied. Responses are private,
no-store. Reuse the existing 400/401/403/404/409/503 error contract.

| Method and route | Behavior |
| --- | --- |
| `POST /membership-periods` | Create one complete calendar period inside an existing agreement. Requires `Idempotency-Key`. |
| `GET /membership-periods` | List authorized periods and their derived settlement state. |
| `GET /membership-periods/:id` | Read a period, price snapshot, site date and effective settlement. |
| `GET /payments` | List existing immutable cash receipts in the permitted coverage scope. |
| `GET /payments/:id` | Read a receipt, its reversal if any and the period's current state. |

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
Repeated/unknown parameters and invalid date ranges are rejected. Date filters
select coverage intersecting the inclusive requested range; for receipts they
filter the associated coverage, not the cash-received timestamp. State filters
apply before pagination. The envelope is `{ items, limit, offset, hasMore }`.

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
| `POST /membership-periods` | `periods.generate` | `periods.read`, `memberships.read`, `members.read` |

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

An organization-defined custom role cannot observe a membership's coverage:
`app.membership_periods` is readable only by legacy Owner and Manager staff, so
an empty period read is not evidence that no coverage exists. Such a role is
therefore refused any plan or date correction of an existing membership instead
of being told whether coverage exists, and it may still change the recorded
status. The refusal is uniform: it is identical whether the membership carries
coverage or not, so it never reveals the existence of a period, a receipt or a
settlement to a role that may not read them. The database trigger that rejects
a protected agreement change stays the last line of defence for every caller.

Concretely, a custom role that holds `memberships.update` (together with the
`memberships.read` echo co-grant the API requires) may change only the
recorded status of an existing membership; a plan or date correction is
refused with 403 FORBIDDEN and nothing is persisted. This is a narrowing
pending GYM-93, which owns the custom-role branch on `app.membership_periods`
and therefore the point at which the coverage becomes observable for such a
caller; it is not a permanent rule. The full dependency matrix and the shipped
capability are recorded in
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
or cash-receipt atomicity, which is still to be implemented.

Manual API testing against shared DEV must wait for coordinated migration
application and the actual candidate API deployment. Use an owned synthetic
agreement, POST a period, GET it again, repeat the same keyed command, then try a
different key for the same interval and verify 409. Confirm the original
agreement dates and recorded status have not changed. Follow the migration
runbook; no fixture reset or migration-test command may target hosted DEV.

## Remaining work

Confirm collection-site, interruption and site-move semantics recorded in Linear.
Then implement cash payment + settlement + idempotency + audit atomically, and
Owner-only reversal preserving the receipt. Test double submission, distinct-key
concurrency, injected failures, exact amounts, seven-day reasoned backdating,
live revocation and immutable paid coverage. Add their executable HTTP contract
and rerun isolated PostgreSQL and hosted acceptance before completing GYM-56.
