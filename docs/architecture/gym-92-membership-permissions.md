# GYM-92 — Custom-role permissions on the Membership operations

- Issue: GYM-92 (parent GYM-71). Authorization work on the four existing
  Membership operations; no new Membership product, no new financial capability.
- Migration: `supabase/migrations/20261019200000_membership_permissions.sql`
  (forward RLS only; the legacy Owner/Manager branches are untouched).
- API: `apps/api/src/memberships/memberships-read.service.ts`,
  `apps/api/src/memberships/memberships-write.service.ts`.
- Web: `apps/web/src/app/dashboard/memberships/`.

This file records the dependency matrix the issue required before the
cross-domain grants were coded, and the capability that actually ships for a
custom role. The OpenAPI contract
([customer-domain-api-contract.yaml](../customer-domain-api-contract.yaml))
refers to it, so the two never drift apart.

## Dependency matrix

Every row names the exact catalogue action the route declares, the table it
reads besides `app.memberships`, the grant it needs on top of that action, the
error it raises when the grant is missing, and what the web shows. "Cross-
resource co-grant" means the key belongs to another resource and is asserted
against that resource's own permission, never against the route's.

| Exact action | Referenced table | Read grant / rollout requirement | Error | UI effect |
| --- | --- | --- | --- | --- |
| Plain list and detail — `GET /memberships`, `GET /memberships/:membershipId` | `app.memberships` (plus `app.sites` for the site-local validity) | `memberships.read`, granted on the role **and** activated in `RBAC_CUSTOM_ROLE_ACTIONS` | 403 FORBIDDEN without the grant or the activation; 404 NOT_FOUND for a membership outside the caller's assigned sites | The list and the detail page render. A role without the grant is refused before dispatch: "Your role cannot read memberships in this organization." |
| Member-filtered read — `GET /memberships?memberId=…` | `app.customers` (the filtered member is resolved to prove it is in scope) | `memberships.read` **plus** the cross-resource co-grant `members.read`; both must be activated | 403 FORBIDDEN without `members.read`; 404 NOT_FOUND for a member outside the caller's scope | The member filter is replaced by "Your role cannot read members, so memberships cannot be filtered by member here." |
| Relation projection — `GET /memberships?include=relations` | `app.customers` and `app.membership_plans`, LEFT JOINed as nullable projections | `memberships.read` only. The relations are nullable by contract, so no co-grant is required and none is implied | 200 with `member: null` / `plan: null` for a relation the caller may not read; the membership row is never dropped | The list cell shows the relation, or "Member unavailable" / "Plan unavailable" for a null relation. The list projection cannot tell a missing relation from an unreadable one, so it does not claim to; the detail page reads the two relations separately and does distinguish a denial from a missing record |
| Standard creation — `POST /memberships` from the empty creation form | `app.customers` (the member), `app.membership_plans` (the plan), `app.memberships` (the insert) | `memberships.create` **plus** the same-resource co-grant `memberships.read` (the contracted echo) **plus** the cross-resource co-grants `members.read` and `plans.read`; all four must be activated | 403 FORBIDDEN when any of the four is missing — denied before any write, nothing persisted; 404 for a member or plan outside the scope; 409 for an inactive organization or a non-active member or plan | The "Add membership" control and the form appear only with the complete set; otherwise the page says the role does not include membership creation |
| Prefilled creation — `POST /memberships` from `/dashboard/memberships/new?memberId=…` | `app.customers` (the prefilled member), `app.membership_plans`, `app.memberships` | The same four keys as standard creation. The prefilled path is a separate surface and re-checks the capability at the member's own site | Same as standard creation | Same as standard creation; the member is fixed and the site follows that member |
| Plan-changing update — `PATCH /memberships/:id` naming a different `planId` | `app.membership_plans` (the referenced plan), `app.membership_periods` (the coverage a correction would touch) | For a **custom role**: `memberships.update` **plus** the `memberships.read` echo co-grant **plus** the conditional cross-resource co-grant `plans.read`, asserted only when the request names a plan. For a **legacy Owner/Manager** the catalogue keys are ignored — the legacy branch of `assertCustomerPermission` reads no catalogue key, so `plans.read` binds no legacy caller — and the plan is looked up in the caller's own scope under the legacy rules | 403 FORBIDDEN for a custom role without `plans.read`; 403 FORBIDDEN for a custom role even with `plans.read` (the coverage guard below); 409 BUSINESS_CONFLICT for a legacy role whose agreement carries coverage; 404 for a plan outside the scope | The plan field is read-only for a custom role, so the web never sends a plan-named request. A legacy role keeps the plan choice |
| Date or status update — `PATCH /memberships/:id` with dates and/or the recorded status | `app.memberships` (the row), `app.membership_periods` (the coverage, for a date change) | `memberships.update` **plus** `memberships.read`. No plan is named, so `plans.read` is not required | 403 FORBIDDEN for a custom role that changes a date (the coverage guard below); 200 for a status-only change; 409 BUSINESS_CONFLICT for a legacy role whose agreement carries coverage | The recorded status is always editable; the date fields are read-only for a custom role |
| Financial correction guard — the agreement protection behind the two rows above | `app.membership_periods`, read by the API under the caller's own scope and enforced by the trigger `private.sync_membership_payment_snapshot` | GYM-93 adds custom-role period visibility under `periods.read` and live site assignment, but `canObserveMembershipCoverage` still excludes custom roles. Membership grants alone do not authorize coverage reads; the correction guard is not conditional on financial grants | A custom role: every plan or date correction is refused with 403 FORBIDDEN, uniformly, before any write, and the refusal never reveals whether coverage exists. A legacy role that can read the coverage: 409 BUSINESS_CONFLICT. The database trigger still rejects a protected change with SQLSTATE 23514 for every caller | The edit form offers the recorded status only for a custom role, and says why |

### Reading the matrix

- A catalogue key that is not activated in `RBAC_CUSTOM_ROLE_ACTIONS` denies
  the whole operation, even with the grant stored on the role. The deployed
  default activates nothing.
- The catalogue keys bind a **custom role** only. A legacy Owner/Manager is
  governed by the legacy branch of `assertCustomerPermission`, which reads no
  catalogue key: the same operation keeps the legacy rules, and a
  cross-resource co-grant is a no-op for it.
- A grant never implies another grant. `memberships.update` does not imply
  `memberships.read`, `members.read` or `plans.read`, and no Membership grant
  implies any period or payment access.
- The web predicates mirror this matrix exactly
  (`apps/web/src/app/dashboard/memberships/contracts.ts`), so the web never
  offers an operation the API refuses, and never refuses one it accepts.

## The capability that ships for a custom role

A custom role that holds `memberships.update` (together with the
`memberships.read` echo co-grant the API requires) **may change only the
recorded status** of an existing membership.

- A plan correction and a date correction are refused, uniformly, with 403
  FORBIDDEN, and nothing is persisted.
- GYM-93 now supplies the custom-role period SELECT branch, and its financial
  API requires stored and activated `periods.read` plus live site assignment.
  Membership grants alone do not imply that access.
- The Membership write path still hard-codes
  `canObserveMembershipCoverage(scope)` to `scope.role !== 'custom'`. Thus even
  a custom caller with financial grants is refused a plan/date correction.
  GYM-93 did not lift this guard; see its
  [reverse-dependency record](gym-93-financial-permissions.md#database-evidence).
- The refusal is identical whether coverage exists or not. Revising it needs
  a separately reviewed Membership change, including denial/error mapping.
- The database trigger `private.sync_membership_payment_snapshot` remains the
  last line of defence for every caller, including a custom one: it rejects a
  protected agreement change with SQLSTATE 23514 regardless of the caller's
  role.

Letting the trigger adjudicate instead of refusing up front would require a
deliberate decision outside GYM-92: the trigger is `SECURITY DEFINER`, so its
coverage check is not RLS-filtered, and the shared SQLSTATE classifier maps
23514 to an internal error, so a trigger rejection would surface as HTTP 500
rather than a refusal the caller can act on. The merged GYM-93 work leaves
this Membership decision unresolved.

## Historical GYM-92 implementation gaps

The following records the original candidate handoff, not current migration
readiness. The generated `20261019200000` catalog is now committed in
`scripts/db/catalogs/20261019200000.json`; do not regenerate frozen history.
Current CI/review and shared-DEV evidence belong in the MR and
[migration runbook](../database-migrations.md).

- The true cumulative catalog for `20261019200000` is not captured yet: it can
  only be produced against a real PostgreSQL 17, so the registered catalog
  file is still the placeholder copied from the previous version. The
  regeneration command is recorded in the issue handoff and must run before
  the candidate is applied. The regeneration tool skips the candidate versions
  whose catalogs are already frozen on develop or main, and refuses to write
  them, so the run reaches the capture step for this version.
- The isolated PostgreSQL acceptance for the custom-role cases lives in
  `apps/api/test/membership-rbac.integration.test.ts` and runs only in the
  database-validation job; it is not proven by a local unit run.
- The `"use server"` relay in `apps/web/src/app/dashboard/memberships/actions.ts`
  has no automated test: the Node test runner cannot import it (`next/cache` is
  unresolvable outside Next), so it is browser evidence only. The write logic
  it calls is covered in `./mutations.test.mjs`.
- Registering a new migration version also obliges the runtime verifier. The
  reviewed column-scoped SELECT grants are pinned per exact catalog version in
  `scripts/db/runtime-contract.mjs`, and `verifyRuntimeProof` compares against
  the latest **registered** version, so a candidate that registers a version
  without granting anything must add the same pin as the version it inherits
  from. `20261019200000` grants nothing and therefore carries the
  `20261019180000` pin. A candidate that does change a grant must be pinned
  explicitly to its own column set. The parallel GYM-82 candidate
  `20261019210000` needs the same pin, and the merged branch needs both.
