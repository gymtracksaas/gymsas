# Membership renewal design

Design for [GYM-68](https://linear.app/egawilldoit/issue/GYM-68/abonnements-definir-les-regles-et-creer-le-parcours-de-renouvellement).
This document prepares implementation; it does not enable a renewal endpoint or
claim that the renewal journey is delivered.

## Product decisions

The product owner approved applying the selected plan's **current price and
duration** at renewal. Create a new agreement with its own immutable snapshots;
keep the previous agreement and its coverage history. Subsequent plan edits must
not rewrite either agreement.

The following proposal is awaiting product confirmation:

- Early renewal starts the day after the previous inclusive end date.
- After expiration, restart on the site's current local date; do not bill the gap.
- A changed plan takes effect on the renewal start date.
- Reject overlapping coverage rather than silently moving or shortening dates.

Already approved in GYM-56: calendar-anniversary arithmetic, original anniversary
preserved across clipped February boundaries, 3/12 calendar-month intervals and
zero-day grace. GYM-67 owns the site timezone and inclusive membership validity
dates. Payment settlement and access validity remain separate.

## Canonical dependencies

Reuse GYM-56's agreement snapshots, `app.membership_periods` and
`private.idempotency_requests`. Do not copy its migration or create a second
period generator or retry ledger in GYM-68. The inspected GYM-56 branch provides
schema work, but no implemented period-generation service to call yet.

Before runtime implementation, agree the shared service contract with GYM-56:

1. A single calendar calculator receives an original anchor, a calendar-month
   offset and the canonical rule identifier. Calculate each boundary from that
   original anchor, never from a clipped previous boundary.
2. A single agreement operation captures the selected plan's current price,
   duration and rule atomically, then generates coverage from those snapshots.
3. A continuation must retain the original anniversary across agreements; define
   its durable linkage/anchor and how a duration change affects the next boundary.
   A restart needs a new anchor. The draft GYM-56 schema alone does not establish
   these renewal semantics.
4. Use one transaction for renewed agreement, coverage, retry record and audit.
   Persist the relationship to the source agreement so two different retry keys
   cannot independently renew the same source. Do not rely on a disabled button.
5. Confirm the API's exact current-snapshot representation with GYM-56 before
   adding fields to existing Member/Plan/Membership responses.

Use half-open coverage `[starts_on, ends_on_exclusive)` internally. A membership
displayed with an inclusive `endDate` ends at `ends_on_exclusive - 1 calendar day`.
For example, an anchored monthly period beginning 31 January 2027 ends exclusively
28 February; its displayed last day is 27 February. The next boundary is 31 March,
not 28 March. Include this example in product review because the exclusive
boundary is different from the displayed last valid day.

## Proposed API and confirmation flow

Finalize and add the executable OpenAPI contract before implementing these routes:

| Operation | Proposed responsibility |
| --- | --- |
| `POST /memberships/:id/renewal-preview` | Authorize the source and selected plan; return proposed dates, current terms, site timezone, evaluated local date and a server-verifiable revision of the proposal. No business writes. |
| `POST /memberships/:id/renewals` | Require the confirmed proposal and an idempotency key; recheck live rights, source, plan terms, local date, overlap and proposal freshness in one transaction. Return the persisted agreement and coverage identifiers. |

Both operations use the verified Supabase bearer identity and explicit
`X-Organization-Id`. Never trust submitted organization/site/member ownership.
Keep private/no-store responses and existing safe domain error shapes. A stale
preview must produce a conflict and require a fresh confirmation; it must not
silently charge a different price or accept different dates.

The web journey starts from the membership detail or member's membership history.
Show member, site, chosen plan, price, duration, dates and any unbilled gap before
confirmation. Generate the retry key once per confirmed proposal and retain it
after a timeout. Retry the same command to recover an uncertain result; do not
create another proposal/key until the previous command has a known outcome.

Reauthorize even an idempotent replay. The same key and same request resolves to
the same resource; changing the request with that key fails. Different keys racing
on the same source must not create multiple successor agreements. A new intended
renewal starts from the resulting successor, not the already-renewed source.

## Implementation and verification order

1. Record remaining product answers and review the anchor/coverage examples.
2. Finalize GYM-56's shared agreement/period/idempotency contract and the renewal
   linkage. Inspect any required forward migration, grants, RLS and catalog.
3. Add the renewal OpenAPI contract, runtime input/output validation and services.
   Reuse `withCustomerWrite`, its organization mutex and only its `tx` queries.
4. Add the preview/confirmation web journey, stale-proposal recovery and durable
   retry behavior without exposing implementation details to reception staff.
5. Run calendar boundary tests and API/web checks. Run real PostgreSQL acceptance
   for atomicity, replay, concurrent keys, unchanged old agreements, snapshot
   preservation, current plan changes, overlap, tenant/site access and live
   suspension/revocation. Include assigned/unassigned Managers and inactive plans
   and members. Keep JWT verification and denied access tests.
6. Run local Sonar diagnostics, verify CI at the final SHA and collect browser
   evidence. Hosted DEV verification follows coordinated schema application and
   actual deployment; synthetic rendering is not hosted acceptance.

No hosted schema write or release is authorized by this design document.
Shared DEV application follows the migration runbook and its owner coordination.

## Branch integration

GYM-68 is stacked on GYM-67, which contains GYM-69. Review only its own changes
against the recorded GYM-67 base, while the eventual MR targets `develop`.
Merge !76 (GYM-69), then !77 (GYM-67), then the GYM-68 candidate after its shared
GYM-56 dependency is integrated. Revalidate after each parent revision.

When parent commits are preserved, Git recognizes the ancestry. If a parent is
squashed/rebased, transplant only GYM-68 commits onto updated `origin/develop`
using the recorded old GYM-67 head as the upstream boundary. Do not blindly merge
or cherry-pick all parent commits again. Resolve conflicts, rerun relevant checks
and obtain review of the new final SHA. Never rewrite another ticket's branch.

Zero conflicts cannot be guaranteed against future edits. Before merging, fetch
current branches, verify prerequisite ancestry, simulate the target merge and
check actual integration behavior. A successful text merge does not prove domain
compatibility with GYM-56.
