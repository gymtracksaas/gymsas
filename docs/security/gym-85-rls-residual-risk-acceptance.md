# GYM-85: RLS residual risk acceptance

Dated evidence for an explicitly accepted security boundary. This is a decision record, not a rule.

- **Issue:** GYM-85 (parent GYM-71). **MR:** !84, branch `feat/85-owner_deactivates_staff`.
- **Recorded:** 18 October 2026, from the repository owner acting as security owner.
- **Decision:** **OPTION A, accept the existing boundary**, with the residual risk documented
  below. No repair is attempted in this MR.

## What the feature does

An Organization Owner deactivates an employee. Access stops immediately, including for a JWT that
was already issued and is still cryptographically valid.

## How authorization is enforced

1. `SupabaseJwtGuard` verifies the token signature, issuer and audience, and derives identity from
   the verified subject only.
2. `withCustomerRead` / `withCustomerWrite` open a transaction and resolve the caller's **live**
   membership for the requested organization. `assertCustomerPermission` then requires
   `resource === 'staff'` to be **Owner-only**, before any site or lifecycle consideration.
3. `bindStaffAdminScope` is the **single** place that writes the privileged transaction-local
   setting `gymtrack.staff_admin_organization_id`. It now takes the already-resolved
   `CustomerScope` and refuses any non-Owner scope.
4. PostgreSQL RLS (`owner_staff_directory_select`, `owner_staff_deactivate_update`) enforces the
   row boundary using that transaction-local organization, scoped to `gymtrack_runtime`.
5. The `revoked_at` write and its audit row commit in one transaction.

`set_config(..., true)` is transaction-local, so the setting is cleared on both commit and
rollback. A test pins that.

## The residual risk, stated precisely

**A holder of the `gymtrack_runtime` database credential can set the transaction-local
`gymtrack.staff_admin_organization_id` by hand and then read or revoke staff rows in the named
organization without proving Owner membership.**

This is a verified **database-level** risk. It is **not** a reachable HTTP exploit: no request path,
injection surface or bound parameter lets an ordinary authenticated caller set that setting, and
`apps/api/src` contains no `sql.raw` or `.unsafe(` with user input.

Why accepting it does not widen the existing contract: `docs/agents/database-security.md` already
states that a holder of the runtime DB credential can set the custom setting and that PostgreSQL
does not independently verify the JWT, with RLS as defence at the row boundary. The pre-existing
tenant policies already derive authorization from the API-set `gymtrack.auth_user_id`, so a
runtime-credential holder could already impersonate any member. This MR adds no new trust class.

## Why no repair fits this MR

- A policy on `app.staff_memberships` that subqueries `app.staff_memberships` to prove Owner-ness is
  rejected by PostgreSQL with `infinite recursion detected in policy`. A test reproduces this.
- A `SECURITY DEFINER` helper would be a broadly executable bypass and is forbidden by repository
  rule.
- No other relation records organization ownership, so there is nothing non-recursive to check.
- A database-side Owner proof would still have to trust a value the API sets, so it would move the
  trust boundary rather than remove it.

The smallest safe hardening available, the Owner guard inside `bindStaffAdminScope`, **is**
implemented in this MR.

## Conditions that make the boundary acceptable

- The privileged setting has exactly one writer, it is Owner-gated, and it is parameterized.
- Every caller reaches it only after a live-Owner resolution in the same transaction.
- The DEV runtime role is `LOGIN` so the API can connect; it stays non-`BYPASSRLS` and narrow:
  `SELECT` only at table level, no
  table-level `UPDATE`, no `DELETE`, and column-level `UPDATE` limited to `revoked_at`.
- `FORCE RLS` is enabled on the affected table.
- Negative tests pin the boundary, including a non-Owner identity with a hand-set setting, the
  cleared scope on rollback, and the recursion impossibility.

## What this record does NOT claim

- It does not claim the residual risk is fixed.
- It does not claim hosted DEV or CI verification.
- It does not approve the migration for shared DEV. The migration remains unapplied and needs its
  own SQL review, isolated database CI and authorized rollout slot.

## Review trigger

Revisit this acceptance when GYM-81 lands. The RBAC migration must change the
`owner_staff_deactivate_update` predicate from the literal `role = 'manager'` to the NULL-safe
`role IS DISTINCT FROM 'owner'` in both `USING` and `WITH CHECK`, as specified in
`docs/architecture/gym-74-custom-rbac-catalog.md`. If a future change introduces a second writer of
`gymtrack.staff_admin_organization_id`, or any path that binds it without live-Owner verification,
this acceptance no longer holds.

## Trigger fired — GYM-81 (19 October 2026)

The GYM-81 expand migration (`supabase/migrations/20261019120000_rbac_foundation.sql`) performed
exactly the required substitution: `owner_staff_deactivate_update` now uses
`role IS DISTINCT FROM 'owner'` in both `USING` and `WITH CHECK`, and the Drizzle write predicate
in `staff-write.service.ts` matches it. The accepted residual boundary described above is
otherwise unchanged — the privileged setting still has one Owner-gated writer, the runtime role is
still created `NOLOGIN` (an environment that needs the API to connect raises it to `LOGIN`, as DEV
and the test harness do) and non-`BYPASSRLS` with `SELECT`-only access to the new role tables,
`FORCE RLS` remains enabled, and the negative tests still pin the boundary. No second writer of
`gymtrack.staff_admin_organization_id` was introduced. See
[the GYM-81 foundation record](../architecture/gym-81-rbac-foundation.md#gym-85-compatibility).
